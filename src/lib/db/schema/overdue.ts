import {
  bigint,
  date,
  index,
  integer,
  jsonb,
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
