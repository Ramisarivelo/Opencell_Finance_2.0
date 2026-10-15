/**
 * Types partagés des extractions et publications Pennylane du cut-off.
 *
 * Tout ce qui est stocké dans l'état de reprise d'une extraction (table
 * `cutoff_extraction_job`) doit rester sérialisable en JSON : objets simples,
 * chaînes et nombres, jamais de Map, Set, Date ni Decimal.
 */

export type QueryParams = Record<string, string | number | boolean | undefined | null>;

/** Sous-ensemble lecture du client Pennylane (injectable dans les tests). */
export type PennylaneReader = {
  get<T = unknown>(path: string, params?: QueryParams): Promise<T>;
};

/** Sous-ensemble écriture (publication), derrière `validatePennylaneConfig`. */
export type PennylaneWriter = PennylaneReader & {
  post<T = unknown>(path: string, json?: unknown): Promise<T>;
  put<T = unknown>(path: string, json?: unknown): Promise<T>;
  getCurrentCompany(): Promise<{ id: string; name: string }>;
};

/** Pièce Pennylane normalisée (port de `schemas.PennylaneDocument`). */
export type PennylaneDocument = {
  id: string;
  documentType: string;
  date: string | null;
  /** Montant en chaîne décimale exacte. */
  amount: string | null;
  currency: string;
  raw: Record<string, unknown>;
};

export type ValidationIssue = {
  severity: "error" | "warning";
  code: string;
  message: string;
  field?: string | null;
  index?: number | null;
};

/** Avancement d'un lot borné (affiché dans la barre de progression). */
export type BatchProgress = {
  /** Unités traitées / à traiter (factures, lignes…). */
  processed: number;
  total: number;
  pending: number;
  /** Appels HTTP de ce lot et cumulés. */
  requests: number;
  totalRequests?: number;
  label?: string;
  stoppedReason?: string;
};

/** Limites d'un lot (legacy : `max_requests=20, max_seconds=40`). */
export type BatchLimits = { maxRequests: number; maxSeconds: number };
export const DEFAULT_BATCH_LIMITS: BatchLimits = { maxRequests: 20, maxSeconds: 40 };
