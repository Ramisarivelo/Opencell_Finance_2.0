import "server-only";
import { type PowerBiConfig, powerBiConfig } from "@/lib/server/env";
import { microsoftFetch, POWERBI_RESOURCE } from "../microsoft/token";

export const POWERBI_API = "https://api.powerbi.com/v1.0/myorg";

/** Limite documentée d'Execute Queries : 100 000 lignes ou 1 000 000 de valeurs. */
export const EXECUTE_QUERIES_MAX_ROWS = 100_000;
export const EXECUTE_QUERIES_MAX_VALUES = 1_000_000;

/**
 * Au-delà de 15 Mo, Execute Queries coupe la réponse sans erreur. Une réponse brute (octets UTF-8, noms
 * `Table[Colonne]` compris) au-delà de ce seuil est donc tenue pour possiblement tronquée.
 */
export const EXECUTE_QUERIES_SAFE_BYTES = 12 * 1024 * 1024;

export type DaxRow = Record<string, unknown>;

/** Résultat trop volumineux ou tronqué : le périmètre de la requête doit être découpé. */
export class PowerBiResultTooLargeError extends Error {}

/** Refus du service (droits, jeu introuvable, limite de débit) : découper la requête n'y changerait rien. */
export class PowerBiAccessError extends Error {}

/** Une requête en échec mérite-t-elle d'être redécoupée en périmètres plus petits ? */
export function shouldSplitAfter(error: unknown): boolean {
  return !(error instanceof PowerBiAccessError);
}

export class PowerBiNotConfiguredError extends Error {
  constructor() {
    super("Power BI non configuré : TENANT_ID, CLIENT_ID et CLIENT_SECRET sont requis.");
  }
}

export function requirePowerBiConfig(): PowerBiConfig {
  const config = powerBiConfig();
  if (!config) throw new PowerBiNotConfiguredError();
  return config;
}

function httpMessage(status: number, what: string): string {
  if (status === 404) {
    return `Power BI HTTP 404 : ${what} introuvable pour ce compte de service. Vérifier les identifiants et ajouter l'application Entra comme membre de l'espace de travail.`;
  }
  if (status === 401 || status === 403) {
    return `Power BI HTTP ${status} : le compte de service n'a pas les droits Dataset.Read.All / Execute Queries sur l'espace de travail.`;
  }
  if (status === 429) {
    return "Power BI HTTP 429 : limite de requêtes Power BI atteinte (ou capacité saturée, par exemple pendant une actualisation du modèle). Réessayer dans quelques minutes.";
  }
  return `Power BI HTTP ${status} : ${what} indisponible.`;
}

/** Limite de débit (429) toujours opposée après les reprises : ni redécoupage, ni jeu de données suivant. */
export class PowerBiThrottledError extends PowerBiAccessError {}

/** Statuts de limitation de débit ou de surcharge : la même requête est rejouée après une pause. */
const THROTTLE_STATUS = new Set([429, 503]);
export const MAX_THROTTLE_RETRIES = 4;
const MAX_THROTTLE_WAIT_MS = 60_000;
/** Délai limite par défaut des reprises d'une requête, bien en deçà des `maxDuration` de 300 s. */
const DEFAULT_RETRY_BUDGET_MS = 90_000;

/**
 * Pause avant la reprise n° `attempt` (0, 1…) : `Retry-After` (secondes ou date HTTP) s'il est fourni,
 * sinon 5 s, 10 s, 20 s, 40 s. `null` si Power BI demande plus de 60 s : inutile de reprendre trop tôt.
 * Un aléa (jusqu'à 20 %) évite que les lecteurs parallèles repartent ensemble.
 */
export function throttleDelayMs(
  attempt: number,
  retryAfter: string | null,
  jitter = Math.random(),
  now = Date.now(),
): number | null {
  const raw = retryAfter?.trim() ?? "";
  let base = 5000 * 2 ** attempt;
  if (/^\d+$/.test(raw)) {
    base = Number(raw) * 1000;
  } else if (raw) {
    const at = Date.parse(raw);
    if (Number.isFinite(at)) base = Math.max(at - now, 0);
  }
  if (base > MAX_THROTTLE_WAIT_MS) return null;
  return Math.min(base + Math.floor(jitter * base * 0.2), MAX_THROTTLE_WAIT_MS);
}

export type ExecuteDaxOptions = {
  /** Instant (ms epoch) au-delà duquel aucune pause de reprise ne doit se terminer ; 0 = aucune reprise. */
  deadline?: number;
};

/**
 * Budget des reprises d'un traitement long (routes à `maxDuration` 300 s) : au-delà, plus de pause, l'erreur
 * claire remonte avec de la marge pour la requête en cours et l'enregistrement.
 */
export const POWERBI_RETRY_BUDGET_MS = 150_000;

/** Délai limite commun à toutes les requêtes d'un traitement, pour rester sous le `maxDuration` de la route. */
export const retryDeadline = (budgetMs: number) => Date.now() + budgetMs;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function powerBiFetch(
  config: PowerBiConfig,
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  return microsoftFetch(config, POWERBI_RESOURCE, `${POWERBI_API}${path}`, init);
}

/** Normalise les clés `Table[Colonne]` / `[Colonne]` renvoyées par Execute Queries. */
export function normalizeDaxRow(row: DaxRow): DaxRow {
  const out: DaxRow = {};
  for (const [key, value] of Object.entries(row)) {
    const match = /\[([^\]]+)\]$/.exec(key);
    out[match ? match[1] : key] = value;
  }
  return out;
}

/**
 * Détail lisible d'une erreur Execute Queries (`code` + premier message de `pbi.error.details`), borné à
 * 300 caractères : jamais le JSON brut, qui peut être volumineux.
 */
export function daxErrorDetail(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const e = error as {
    code?: unknown;
    message?: unknown;
    "pbi.error"?: { code?: unknown; details?: unknown };
  };
  const pbi = e["pbi.error"];
  const details = Array.isArray(pbi?.details) ? (pbi.details as { detail?: { value?: unknown } }[]) : [];
  const parts = [
    typeof pbi?.code === "string" ? pbi.code : typeof e.code === "string" ? e.code : "",
    details.map((d) => d?.detail?.value).find((v) => typeof v === "string") ??
      (typeof e.message === "string" ? e.message : ""),
  ].filter((part): part is string => typeof part === "string" && part !== "");
  const text = parts.join(" : ").replace(/\s+/g, " ").trim();
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

const withDetail = (message: string, error: unknown) => {
  const detail = daxErrorDetail(error);
  return detail ? `${message} (${detail})` : message;
};

/** Vérifie la réponse Execute Queries et renvoie les lignes normalisées. */
export function parseExecuteQueries(payload: unknown): DaxRow[] {
  const root = payload as {
    error?: unknown;
    results?: { error?: unknown; tables?: { error?: unknown; rows?: unknown }[] }[];
  };
  if (root?.error) throw new Error(withDetail("Power BI a retourné une erreur de requête.", root.error));
  const results = root?.results ?? [];
  if (results.length !== 1 || results[0].error) {
    throw new PowerBiResultTooLargeError(
      withDetail("Résultat Power BI incomplet ou tronqué.", results[0]?.error),
    );
  }
  const tables = results[0].tables ?? [];
  if (tables.length !== 1 || tables[0].error) {
    throw new PowerBiResultTooLargeError(
      withDetail("Table Power BI absente ou incomplète.", tables[0]?.error),
    );
  }
  const rows = tables[0].rows;
  if (!Array.isArray(rows)) throw new Error("Réponse Power BI invalide.");
  if (rows.length >= EXECUTE_QUERIES_MAX_ROWS) {
    throw new PowerBiResultTooLargeError("Limite de lignes Power BI atteinte : affiner la requête.");
  }
  return rows.map((row) => normalizeDaxRow(row as DaxRow));
}

const datasetCache = new Map<string, string>();

/** Jeu de données configuré, sinon premier jeu de l'espace contenant `Fact_Revenue`. */
export async function resolveDatasetId(config: PowerBiConfig): Promise<string> {
  if (config.datasetId) return config.datasetId;
  const cached = datasetCache.get(config.workspaceId);
  if (cached) return cached;
  const response = await powerBiFetch(config, `/groups/${config.workspaceId}/datasets`, {
    timeoutMs: 45_000,
  });
  if (!response.ok) throw new Error(httpMessage(response.status, "espace de travail"));
  const datasets = ((await response.json()) as { value?: { id?: string }[] }).value ?? [];
  for (const dataset of datasets) {
    if (!dataset.id) continue;
    try {
      // Sonde sans reprise : appelée aussi par des routes à 60 s (actualisation du modèle).
      await executeDax(config, "EVALUATE TOPN(1, 'Fact_Revenue')", dataset.id, { deadline: 0 });
      datasetCache.set(config.workspaceId, dataset.id);
      return dataset.id;
    } catch (error) {
      // Limite de débit : la cause réelle remonte, sans essayer les autres jeux de données.
      if (error instanceof PowerBiThrottledError) throw error;
      // Jeu de données sans Fact_Revenue ou inaccessible : on essaie le suivant.
    }
  }
  throw new Error("Aucun jeu de données de l'espace de travail ne contient la table Fact_Revenue.");
}

/** Exécute une requête DAX et renvoie les lignes (clés sans préfixe de table). */
export async function executeDax(
  config: PowerBiConfig,
  query: string,
  datasetId?: string,
  options: ExecuteDaxOptions = {},
): Promise<DaxRow[]> {
  const deadline = options.deadline ?? retryDeadline(DEFAULT_RETRY_BUDGET_MS);
  const id = datasetId ?? (await resolveDatasetId(config));
  const send = () =>
    powerBiFetch(config, `/groups/${config.workspaceId}/datasets/${id}/executeQueries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queries: [{ query }],
        serializerSettings: { includeNulls: true },
      }),
      timeoutMs: 120_000,
    });
  let response = await send();
  // Limite de débit d'Execute Queries : une pause suffit, l'extraction n'a pas à échouer au premier refus.
  // Les pauses s'arrêtent au délai limite, pour que la route renvoie une erreur lisible avant `maxDuration`.
  for (let attempt = 0; THROTTLE_STATUS.has(response.status) && attempt < MAX_THROTTLE_RETRIES; attempt++) {
    const delay = throttleDelayMs(attempt, response.headers.get("Retry-After"));
    if (delay === null || Date.now() + delay > deadline) break;
    await response.body?.cancel().catch(() => {});
    await wait(delay);
    response = await send();
  }
  if (!response.ok) {
    const message = httpMessage(response.status, "jeu de données");
    if (response.status === 429) throw new PowerBiThrottledError(message);
    // 503 reste une erreur ordinaire : une requête trop lourde pour la capacité se redécoupe.
    throw [401, 403, 404].includes(response.status) ? new PowerBiAccessError(message) : new Error(message);
  }
  const body = await response.text();
  if (Buffer.byteLength(body, "utf8") >= EXECUTE_QUERIES_SAFE_BYTES) {
    throw new PowerBiResultTooLargeError(
      "Réponse Power BI proche de la limite de 15 Mo : périmètre à découper.",
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new PowerBiResultTooLargeError("Réponse Power BI illisible (tronquée ?).");
  }
  return parseExecuteQueries(payload);
}

/** Échappe une chaîne pour un littéral DAX entre guillemets doubles. */
export function daxString(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
