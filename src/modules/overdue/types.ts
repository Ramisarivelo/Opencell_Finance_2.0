import type { IsoDate } from "@/lib/core/dates";

/**
 * Types d'échange du module « Factures en retard ». Les montants sont des
 * chaînes décimales exactes, les dates des chaînes ISO, les horodatages des
 * chaînes ISO UTC.
 */

export const AGING_BUCKETS = [
  "1–30 jours",
  "31–60 jours",
  "61–90 jours",
  "91–180 jours",
  ">180 jours",
] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export type InvoiceLine = { lineId: string; amountInclVat: string; baseAmountExVat: string };

/** Statut de traitement : « Traité » = date de paiement attendue déjà validée. */
export const TREATMENTS = ["À traiter", "Traité"] as const;
export type Treatment = (typeof TREATMENTS)[number];

/** Une facture échue, telle qu'affichée dans la grille. */
export type OverdueRow = {
  invoiceId: string;
  invoiceNumber: string;
  customer: string;
  currency: string;
  invoiceDate: IsoDate;
  dueDate: IsoDate;
  total: string;
  remaining: string;
  lines: InvoiceLine[];
  daysPastDue: number;
  agingBucket: AgingBucket;
  treatment: Treatment;
  /** Date validée (« Traité ») ou date proposée (échéance + 60 jours, « À traiter »). */
  expectedDate: IsoDate;
  /** Révision de la date validée ; 0 si jamais validée. */
  revision: number;
  validatedBy: string | null;
  validatedAt: string | null;
  firstSeenAt: string;
  /** Apparue après la première synchronisation et pas encore traitée. */
  isNew: boolean;
};

export type Origin = "manual" | "rule";

export type DateChange = {
  id: number;
  invoiceId: string;
  invoiceNumber: string;
  previousDate: IsoDate;
  newDate: IsoDate;
  origin: Origin;
  ruleDays: number | null;
  actor: string | null;
  changedAt: string;
  revision: number;
};

export type SyncStats = {
  mode: "incremental" | "full";
  scanned: number;
  added: number;
  updated: number;
  dropped: number;
  anomalies: number;
  anomalyList: SyncAnomaly[];
};

export type SyncAnomaly = { invoiceId: string; invoiceNumber: string; reason: string };

/** État de synchronisation affiché par la page. */
export type SyncInfo = {
  lastSyncAt: string | null;
  lastFullSyncAt: string | null;
  lastStats: SyncStats | null;
  running: boolean;
  error: string | null;
};
