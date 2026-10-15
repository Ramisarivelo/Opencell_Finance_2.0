import {
  bigint,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt } from "./shared";

// Tables du module « overdue » (Factures en retard).

/**
 * @deprecated Remplacée par `overdue_invoice` + `overdue_sync_state` (synchronisation
 * incrémentale). Plus lue ni écrite ; table à supprimer par l'intégrateur.
 * Extraction Pennylane des factures en retard, construite par lots bornés
 * (`state` = état sérialisé de `ExtractionState`). Seule la dernière extraction
 * complète d'une société est conservée ; une extraction en échec n'efface rien.
 */
export const overdueExtraction = pgTable(
  "overdue_extraction",
  {
    id: uuid().primaryKey().defaultRandom(),
    companyId: text().notNull(),
    asOfDate: date().notNull(),
    /** running → complete | failed */
    status: text().notNull(),
    /** Compteur de lots : verrou optimiste contre deux boucles concurrentes. */
    step: integer().notNull().default(0),
    state: jsonb().notNull(),
    error: text(),
    createdBy: text().notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("overdue_extraction_company_idx").on(t.companyId, t.status, t.createdAt)],
);

/**
 * Date de paiement attendue retenue par facture (remplace la table SQLite
 * `correction`). `revision` sert au verrouillage optimiste. `source` fige les
 * lignes et le solde validés, au format JSON de l'ancienne application.
 */
export const overdueCorrection = pgTable(
  "overdue_correction",
  {
    companyId: text().notNull(),
    invoiceId: text().notNull(),
    expectedDate: date().notNull(),
    revision: integer().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    source: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.invoiceId] })],
);

/** Journal des changements de date, en ajout seul (remplace `date_change`). */
export const overdueDateChange = pgTable(
  "overdue_date_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    companyId: text().notNull(),
    invoiceId: text().notNull(),
    invoiceNumber: text().notNull(),
    previousDate: date().notNull(),
    newDate: date().notNull(),
    /** manual | rule */
    origin: text().notNull(),
    ruleDays: integer(),
    /** E-mail Entra de l'utilisateur. */
    actor: text(),
    changedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    revision: integer().notNull(),
    source: jsonb().notNull(),
  },
  (t) => [
    unique("overdue_date_change_revision_uq").on(t.companyId, t.invoiceId, t.revision),
    index("overdue_date_change_company_idx").on(t.companyId, t.id),
  ],
);

/**
 * @deprecated Publication SharePoint / Power BI supprimée : remplacée par
 * `overdue_payment_date`. Plus lue ni écrite ; table à supprimer par l'intégrateur.
 * Dernière publication SharePoint / Power BI par périmètre (espace de travail,
 * jeu de données, société) : remplace `last_publication.json`. La copie locale
 * du classeur d'origine est remplacée par l'historique des versions SharePoint :
 * `previousEtag` et `previousModifiedAt` identifient la version écrasée.
 */
export const overduePublication = pgTable("overdue_publication", {
  scope: text().primaryKey(),
  workspaceId: text().notNull(),
  datasetId: text().notNull(),
  companyId: text().notNull(),
  /** prepared → upload_started → source_saved → refresh_pending → verified | refresh_failed */
  status: text().notNull(),
  sourceUrl: text().notNull(),
  driveId: text(),
  itemId: text(),
  previousEtag: text(),
  previousModifiedAt: text(),
  newEtag: text(),
  rows: jsonb().notNull(),
  counts: jsonb().notNull(),
  requestId: text(),
  actor: text().notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * @deprecated Voir `overdue_publication`.
 * Verrou de publication (remplace le fichier `.lock` créé en O_EXCL) : une
 * ligne par périmètre. Un verrou plus ancien que la durée maximale d'une
 * fonction est considéré comme abandonné.
 */
export const overduePublicationLock = pgTable("overdue_publication_lock", {
  scope: text().primaryKey(),
  token: text().notNull(),
  actor: text().notNull(),
  acquiredAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * Factures clients échues et impayées, miroir local de Pennylane
 * (`GET /customer_invoices`), tenu à jour de façon incrémentale. Une ligne par
 * facture ; une facture soldée, annulée ou supprimée est retirée. Le statut
 * « À traiter » / « Traité » n'est pas stocké ici : une facture est « Traitée »
 * si une ligne existe dans `overdue_correction`.
 */
export const overdueInvoice = pgTable(
  "overdue_invoice",
  {
    companyId: text().notNull(),
    invoiceId: text().notNull(),
    invoiceNumber: text().notNull(),
    customerId: text().notNull(),
    customer: text().notNull(),
    currency: text().notNull(),
    invoiceDate: date().notNull(),
    dueDate: date().notNull(),
    /** Total TTC de la facture. */
    total: numeric({ precision: 18, scale: 2 }).notNull(),
    /** Solde restant dû TTC (`remaining_amount_with_tax`). */
    remaining: numeric({ precision: 18, scale: 2 }).notNull(),
    /** Lignes `[{ lineId, amountInclVat, baseAmountExVat }]`, lues une fois par version de facture. */
    lines: jsonb().notNull(),
    /** `updated_at` Pennylane de la version synchronisée. */
    pennylaneUpdatedAt: text(),
    /** Première apparition dans la liste des retards (met en avant les nouvelles factures). */
    firstSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    syncedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.companyId, t.invoiceId] }),
    index("overdue_invoice_due_idx").on(t.companyId, t.dueDate),
  ],
);

/**
 * État de la synchronisation incrémentale d'une société : filigrane `updated_at`
 * de la dernière synchronisation terminée et exécution en cours (par lots,
 * reprise par curseur, verrou optimiste `step`).
 */
export const overdueSyncState = pgTable("overdue_sync_state", {
  companyId: text().primaryKey(),
  /** Filigrane : les modifications Pennylane antérieures sont déjà intégrées. */
  watermark: text(),
  /** Date de référence (« aujourd'hui ») de la dernière synchronisation terminée. */
  lastAsOfDate: date(),
  lastSyncAt: timestamp({ withTimezone: true }),
  /** Première synchronisation complète terminée (« Nouvelle » ne s'applique qu'après). */
  initialSyncAt: timestamp({ withTimezone: true }),
  lastFullSyncAt: timestamp({ withTimezone: true }),
  lastStats: jsonb(),
  /** idle | running | failed */
  status: text().notNull().default("idle"),
  /** État sérialisé de l'exécution en cours (`SyncRun`), null au repos. */
  run: jsonb(),
  step: integer().notNull().default(0),
  error: text(),
  startedBy: text(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * POINT D'INTÉGRATION POWER BI. Dates de paiement attendues validées, une ligne
 * par ligne de facture (granularité de `Fact_Revenue`). Écrite dans la même
 * transaction que la validation. Voir `docs/retards-powerbi.md`.
 *
 * Clé de fusion Power BI : `invoice_id` = « Invoice ID » (numéro de facture) et
 * `invoice_line_id` = « Invoice Line ID » (identifiant de ligne Pennylane ;
 * chaîne vide si Pennylane ne renvoie aucune ligne). `pennylane_invoice_id` est
 * l'identifiant technique.
 */
export const overduePaymentDate = pgTable(
  "overdue_payment_date",
  {
    companyId: text().notNull(),
    /** Identifiant technique Pennylane de la facture. */
    pennylaneInvoiceId: text().notNull(),
    /** Identifiant de ligne Pennylane ('' si facture sans ligne). */
    invoiceLineId: text().notNull(),
    /** Numéro de facture affiché (« Invoice ID » de Fact_Revenue). */
    invoiceId: text().notNull(),
    customer: text().notNull(),
    dueDate: date().notNull(),
    currency: text().notNull(),
    amountInclVat: numeric({ precision: 18, scale: 2 }).notNull(),
    baseAmountExVat: numeric({ precision: 18, scale: 2 }).notNull(),
    /** Solde restant de la facture entière à la validation. */
    invoiceRemaining: numeric({ precision: 18, scale: 2 }).notNull(),
    /** « Date payment expected ». */
    expectedPaymentDate: date().notNull(),
    revision: integer().notNull(),
    validatedBy: text().notNull(),
    validatedAt: timestamp({ withTimezone: true }).notNull(),
    /** validated (facture encore due) | closed (facture soldée ou retirée de Pennylane). */
    status: text().notNull().default("validated"),
    closedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.companyId, t.pennylaneInvoiceId, t.invoiceLineId] }),
    index("overdue_payment_date_invoice_idx").on(t.companyId, t.invoiceId),
  ],
);
