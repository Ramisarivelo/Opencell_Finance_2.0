import "server-only";
import { setTimeout as delay } from "node:timers/promises";
import {
  normalizeDaxRow,
  parseExecuteQueries,
  powerBiFetch,
  resolveDatasetId,
} from "@/lib/integrations/powerbi/client";
import type { PowerBiConfig } from "@/lib/server/env";
import { PredictionSourceError } from "./errors";
import { type ExtractionLimits, extractPredictionSources, type QueryRunner } from "./source-extraction";

/** Only transport failures are retryable; schema/mapping failures remain terminal. */
async function sourceFetch(
  config: PowerBiConfig,
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
) {
  try {
    return await powerBiFetch(config, path, init);
  } catch (error) {
    const reason = init.signal?.aborted ? init.signal.reason : error;
    const timedOut = reason instanceof Error && ["TimeoutError", "AbortError"].includes(reason.name);
    if (init.signal?.aborted && !timedOut) throw reason;
    throw new PredictionSourceError(
      timedOut ? "NETWORK_TIMEOUT" : "NETWORK_FAILURE",
      "Transport Power BI interrompu.",
      "Relancer le lot complet dans la limite des tentatives.",
    );
  }
}

/** Validate an HTTP-200 body too; size/error payloads are not successful data. */
export function parsePredictionPayload(text: string, maxBytes = 12_000_000) {
  if (Buffer.byteLength(text, "utf8") >= maxBytes)
    throw new PredictionSourceError(
      "RESPONSE_TOO_LARGE",
      "Réponse proche de la limite en octets.",
      "Redécouper le périmètre.",
    );
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    throw new PredictionSourceError(
      "INVALID_JSON",
      "Réponse Power BI illisible.",
      "Relancer l’extraction complète.",
    );
  }
  const nested = JSON.stringify(body);
  const results = body?.results as { error?: unknown; tables?: { error?: unknown }[] }[] | undefined;
  if (
    body?.error ||
    (Array.isArray(results) && results.some((r) => r.error || r.tables?.some((t) => t.error)))
  ) {
    const size =
      /MoreThanAllowed|QueryResultTooLarge|exceeded.*(?:rows|values|size)|More than.*(?:rows|values)/i.test(
        nested,
      );
    throw new PredictionSourceError(
      size ? "TRUNCATED_RESPONSE" : "DAX_ERROR",
      "Power BI signale une erreur dans la réponse.",
      "Vérifier le schéma et les limites ; aucune réponse partielle n’est conservée.",
    );
  }
  try {
    return parseExecuteQueries(body);
  } catch {
    throw new PredictionSourceError(
      "TRUNCATED_RESPONSE",
      "Structure Execute Queries incomplète.",
      "Vérifier les partitions et relancer.",
    );
  }
}

export function createPredictionRunner(
  config: PowerBiConfig,
  datasetId: string,
  maxBytes?: number,
  signal?: AbortSignal,
): QueryRunner {
  let previous = 0;
  return async (query) => {
    signal?.throwIfAborted();
    // Sequential INT02 calls stay below 120/min; cross-job throttling belongs to INT05.
    const wait = Math.max(0, 600 - (Date.now() - previous));
    if (wait) await delay(wait, undefined, { signal });
    previous = Date.now();
    const response = await sourceFetch(
      config,
      `/groups/${config.workspaceId}/datasets/${datasetId}/executeQueries`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ queries: [{ query }], serializerSettings: { includeNulls: true } }),
        timeoutMs: 120_000,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : undefined,
      },
    );
    if (!response.ok)
      throw new PredictionSourceError(
        `HTTP_${response.status}`,
        "Extraction Power BI refusée ou indisponible.",
        response.status === 429
          ? "Attendre le délai Retry-After avant de relancer le lot complet."
          : "Vérifier la configuration et les droits Execute Queries.",
        retryAfterSeconds(response),
      );
    return parsePredictionPayload(await response.text(), maxBytes).map(normalizeDaxRow);
  };
}

async function refreshStamp(config: PowerBiConfig, datasetId: string, signal?: AbortSignal) {
  const response = await sourceFetch(
    config,
    `/groups/${config.workspaceId}/datasets/${datasetId}/refreshes?$top=1`,
    { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : undefined },
  );
  if (!response.ok)
    throw new PredictionSourceError(
      "REFRESH_STATE_UNAVAILABLE",
      "État d’actualisation non vérifiable.",
      "Vérifier l’accès au suivi des actualisations du dataset.",
    );
  const body = (await response.json()) as {
    value?: { requestId?: string; startTime?: string; endTime?: string; status?: string }[];
  };
  if (!Array.isArray(body.value))
    throw new PredictionSourceError(
      "REFRESH_STATE_UNAVAILABLE",
      "Historique d’actualisation invalide.",
      "Vérifier le dataset.",
    );
  const latest = body.value[0];
  if (latest && !["Completed", "Failed", "Cancelled", "Disabled"].includes(latest.status ?? ""))
    throw new PredictionSourceError(
      "REFRESH_RUNNING",
      "Une actualisation est en cours ou indéterminée.",
      "Attendre sa fin avant le gel.",
    );
  return JSON.stringify(latest ?? null);
}

export async function fetchPredictionSources(
  config: PowerBiConfig,
  limits: Partial<ExtractionLimits> = {},
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const datasetId = await resolveDatasetId(config);
  signal?.throwIfAborted();
  const startedAt = new Date().toISOString();
  const before = await refreshStamp(config, datasetId, signal);
  const sources = await extractPredictionSources(
    createPredictionRunner(config, datasetId, limits.bytes, signal),
    limits,
  );
  const after = await refreshStamp(config, datasetId, signal);
  if (before !== after)
    throw new PredictionSourceError(
      "REFRESH_CHANGED",
      "Le modèle a été actualisé pendant le lot.",
      "Relancer historique et Forecast ensemble.",
    );
  return {
    ...sources,
    datasetId,
    startedAt,
    finishedAt: new Date().toISOString(),
    refreshStamp: before,
    consistency: "COUNTS_AND_REFRESH_HISTORY_ONLY" as const,
    publicationAuthorized: false as const,
  };
}

function retryAfterSeconds(response: Response): number | undefined {
  const raw = response.headers.get("retry-after");
  if (!raw) return undefined;
  const numeric = Number(raw);
  const seconds = Number.isFinite(numeric) ? numeric : (Date.parse(raw) - Date.now()) / 1000;
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  if (seconds > 86400)
    throw new PredictionSourceError(
      "RETRY_AFTER_TOO_LONG",
      "Reprise différée au-delà de la limite.",
      "Revoir manuellement la disponibilité du service.",
    );
  return Math.ceil(seconds);
}
