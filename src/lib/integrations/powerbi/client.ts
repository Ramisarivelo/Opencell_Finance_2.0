import "server-only";
import { type PowerBiConfig, powerBiConfig } from "@/lib/server/env";
import { microsoftFetch, POWERBI_RESOURCE } from "../microsoft/token";

export const POWERBI_API = "https://api.powerbi.com/v1.0/myorg";

/** Limite documentée d'Execute Queries : 100 000 lignes ou 1 000 000 de valeurs. */
export const EXECUTE_QUERIES_MAX_ROWS = 100_000;
export const EXECUTE_QUERIES_MAX_VALUES = 1_000_000;

export type DaxRow = Record<string, unknown>;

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
  return `Power BI HTTP ${status} : ${what} indisponible.`;
}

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

/** Vérifie la réponse Execute Queries et renvoie les lignes normalisées. */
export function parseExecuteQueries(payload: unknown): DaxRow[] {
  const root = payload as {
    error?: unknown;
    results?: { error?: unknown; tables?: { error?: unknown; rows?: unknown }[] }[];
  };
  if (root?.error) throw new Error("Power BI a retourné une erreur de requête.");
  const results = root?.results ?? [];
  if (results.length !== 1 || results[0].error) {
    throw new Error("Résultat Power BI incomplet ou tronqué.");
  }
  const tables = results[0].tables ?? [];
  if (tables.length !== 1 || tables[0].error) {
    throw new Error("Table Power BI absente ou incomplète.");
  }
  const rows = tables[0].rows;
  if (!Array.isArray(rows)) throw new Error("Réponse Power BI invalide.");
  if (rows.length >= EXECUTE_QUERIES_MAX_ROWS) {
    throw new Error("Limite de lignes Power BI atteinte : affiner la requête.");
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
      await executeDax(config, "EVALUATE TOPN(1, 'Fact_Revenue')", dataset.id);
      datasetCache.set(config.workspaceId, dataset.id);
      return dataset.id;
    } catch {
      // Jeu de données sans Fact_Revenue : on essaie le suivant.
    }
  }
  throw new Error("Aucun jeu de données de l'espace de travail ne contient la table Fact_Revenue.");
}

/** Exécute une requête DAX et renvoie les lignes (clés sans préfixe de table). */
export async function executeDax(
  config: PowerBiConfig,
  query: string,
  datasetId?: string,
): Promise<DaxRow[]> {
  const id = datasetId ?? (await resolveDatasetId(config));
  const response = await powerBiFetch(config, `/groups/${config.workspaceId}/datasets/${id}/executeQueries`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      queries: [{ query }],
      serializerSettings: { includeNulls: true },
    }),
    timeoutMs: 120_000,
  });
  if (!response.ok) throw new Error(httpMessage(response.status, "jeu de données"));
  return parseExecuteQueries(await response.json());
}

/** Échappe une chaîne pour un littéral DAX entre guillemets doubles. */
export function daxString(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
