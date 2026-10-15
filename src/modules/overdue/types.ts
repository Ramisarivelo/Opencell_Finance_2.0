import type { IsoDate } from "@/lib/core/dates";

/**
 * Types d'échange du module « Factures en retard » (port de
 * `integrations/pennylane/overdue.py` et des modules `overdue_*`).
 *
 * Les montants sont des chaînes décimales exactes, les dates des chaînes ISO.
 */

/** Une ligne de facture impayée et échue (colonnes `COLUMNS` de l'ancienne application). */
export type OverdueLine = {
  /** Numéro de facture affiché (« Invoice ID »). */
  invoiceNumber: string;
  /** « Invoice Line ID » Pennylane. */
  lineId: string;
  amountInclVat: string;
  baseAmountExVat: string;
  invoiceDate: IsoDate;
  dueDate: IsoDate;
  customer: string;
  /** « Date payment expected » : seule colonne modifiable. */
  expectedDate: IsoDate;
  currency: string;
  daysPastDue: number;
  agingBucket: AgingBucket;
  /** « Pennylane Invoice ID » : identifiant technique de la facture. */
  invoiceId: string;
};

export type InvoiceBalance = {
  invoiceId: string;
  invoiceNumber: string;
  customer: string;
  currency: string;
  /** « Remaining Amount with VAT ». */
  remaining: string;
};

export type AuditEntry = { invoiceNumber: string; invoiceId: string; reason: string };

export type InvoiceState = { number: string; paidConfirmed: boolean };

export const AGING_BUCKETS = [
  "1–30 jours",
  "31–60 jours",
  "61–90 jours",
  "91–180 jours",
  ">180 jours",
] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** Extraction complète (équivalent du dictionnaire `snapshot` Python). */
export type OverdueSnapshot = {
  companyId: string;
  companyName: string;
  /** Date de référence (« as_of_date ») : échéance strictement antérieure. */
  asOfDate: IsoDate;
  /** Horodatage UTC ISO de fin de lecture. */
  readAt: string;
  complete: boolean;
  rows: OverdueLine[];
  balances: InvoiceBalance[];
  audit: AuditEntry[];
  invoiceStates: Record<string, InvoiceState>;
  invoicesScanned: number;
};

export type Origin = "manual" | "rule";
/** Origine d'une date : saisie manuelle ou règle « échéance + N jours ». */
export type OriginEntry = [Origin, number | null];

export type Correction = {
  companyId: string;
  invoiceId: string;
  expectedDate: IsoDate;
  revision: number;
  updatedAt: string;
  source: CorrectionSource;
};

/** Contexte figé au moment de la validation (format JSON de l'ancienne base SQLite). */
export type CorrectionSource = {
  lines: Record<string, unknown>[];
  read_at?: string | null;
  as_of_date?: string | null;
  balance?: Record<string, unknown>[];
};

export type ReconciliationStatus =
  | "Nouvelle / non traitée"
  | "Déjà traitée"
  | "À vérifier"
  | "Payée confirmée"
  | "Absente / à vérifier";

export type ReconciliationRow = {
  invoiceId: string;
  invoiceNumber: string;
  status: ReconciliationStatus;
  restoredDate: IsoDate | null;
  expired: boolean;
  reason: string;
};

export const VIEWS = ["À traiter", "Déjà traitées", "Toutes"] as const;
export type WorkView = (typeof VIEWS)[number];

export type QueueRow = {
  invoiceId: string;
  invoiceNumber: string;
  expectedDate: IsoDate;
  status: Exclude<WorkView, "Toutes">;
  reason: string;
  expired: boolean;
};

export type DateChange = {
  id: number;
  companyId: string;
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

/** Étapes de publication SharePoint / Power BI (même vocabulaire que `last_publication.json`). */
export const PUBLICATION_STATUSES = [
  "prepared",
  "upload_started",
  "source_saved",
  "refresh_pending",
  "verified",
  "refresh_failed",
] as const;
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];

export type PublicationCounts = { added_rows: number; updated_rows: number; unchanged_rows: number };

export type PublicationPreviewRow = {
  invoiceNumber: string;
  lineId: string;
  action: "Ajout" | "Mise à jour";
  oldDate: IsoDate | null;
  newDate: IsoDate;
};

/** Clés vérifiées dans Power BI : facture, ligne, date attendue. */
export type PublishedRow = { invoiceNumber: string; lineId: string; expectedDate: IsoDate };
