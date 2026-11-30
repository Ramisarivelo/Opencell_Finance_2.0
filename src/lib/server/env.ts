import "server-only";

/**
 * Lecture centralisée des variables d'environnement serveur.
 *
 * Aucune fonction ne lève d'exception quand un secret manque : chaque
 * intégration renvoie `null` et l'interface affiche « non configuré ». Le
 * déploiement reste ainsi utilisable avant la saisie des secrets.
 */

function value(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function booleanEnv(name: string, fallback: boolean): boolean {
  const raw = value(name);
  if (raw === undefined) return fallback;
  const normalized = raw.toLowerCase();
  if (["1", "true", "yes", "oui", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "non", "off"].includes(normalized)) return false;
  throw new Error(`Valeur booléenne invalide pour ${name} : ${raw}.`);
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MicrosoftConfig = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
};

/** Application Entra (identifiants applicatifs) partagée par Power BI, Graph et le SSO. */
export function microsoftConfig(): MicrosoftConfig | null {
  const tenantId = value("TENANT_ID");
  const clientId = value("CLIENT_ID");
  const clientSecret = value("CLIENT_SECRET");
  if (!tenantId || !clientId || !clientSecret) return null;
  return { tenantId, clientId, clientSecret };
}

/** Espace de travail « Opencell » (identifiant public, déjà utilisé par l'ancienne app). */
export const DEFAULT_POWERBI_WORKSPACE_ID = "95a0cb91-b99e-4d18-b535-054b83f87240";

export type PowerBiConfig = MicrosoftConfig & {
  workspaceId: string;
  /** Absent : le jeu de données est découvert automatiquement dans l'espace de travail. */
  datasetId: string | undefined;
};

export function powerBiConfig(): PowerBiConfig | null {
  const microsoft = microsoftConfig();
  if (!microsoft) return null;
  const workspaceId = value("POWERBI_WORKSPACE_ID") ?? DEFAULT_POWERBI_WORKSPACE_ID;
  const datasetId = value("POWERBI_DATASET_ID");
  if (!UUID.test(workspaceId) || (datasetId && !UUID.test(datasetId))) {
    throw new Error("POWERBI_WORKSPACE_ID / POWERBI_DATASET_ID doivent être des UUID.");
  }
  return { ...microsoft, workspaceId, datasetId };
}

export type PennylaneEnvironment = "sandbox" | "production";

export type PennylaneConfig = {
  baseUrl: string;
  apiToken: string | undefined;
  companyId: string | undefined;
  environment: PennylaneEnvironment;
  readOnly: boolean;
  dryRun: boolean;
  allowProductionWrites: boolean;
};

/** Secret des tâches planifiées Vercel (`Authorization: Bearer …`) ; `null` = tâches désactivées. */
export function cronSecret(): string | null {
  return value("CRON_SECRET") ?? null;
}

/** Jeton porteur de l'export HTTPS lu par Power BI ; `null` = export désactivé. */
export function powerbiExportToken(): string | null {
  return value("POWERBI_EXPORT_TOKEN") ?? null;
}

export const PENNYLANE_DEFAULT_BASE_URL = "https://app.pennylane.com/api/external/v2";

/** Paramètres Pennylane. Lecture seule et simulation sont actives par défaut. */
export function pennylaneConfig(): PennylaneConfig {
  const environment = (value("PENNYLANE_ENV") ?? "sandbox").toLowerCase();
  if (environment !== "sandbox" && environment !== "production") {
    throw new Error("PENNYLANE_ENV doit être sandbox ou production.");
  }
  return {
    baseUrl: (value("PENNYLANE_BASE_URL") ?? PENNYLANE_DEFAULT_BASE_URL).replace(/\/+$/, ""),
    apiToken: value("PENNYLANE_API_TOKEN"),
    companyId: value("PENNYLANE_COMPANY_ID"),
    environment,
    readOnly: booleanEnv("PENNYLANE_READ_ONLY", true),
    dryRun: booleanEnv("PENNYLANE_DRY_RUN", true),
    allowProductionWrites: booleanEnv("PENNYLANE_ALLOW_PRODUCTION_WRITES", false),
  };
}

/**
 * Contournement de l'authentification pour le développement local uniquement
 * (jamais actif sur Vercel ni en production).
 */
export function authBypassEnabled(): boolean {
  return process.env.AUTH_DEV_BYPASS === "1" && process.env.NODE_ENV !== "production" && !process.env.VERCEL;
}
