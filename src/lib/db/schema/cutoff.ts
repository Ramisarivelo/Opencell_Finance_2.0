import { date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, money, rate } from "./shared";

/**
 * Brouillon d'une écriture de cut-off, par action (PCA, FAE, AAE) et
 * mois de clôture. Remplace les fichiers JSON `data/cutoff/<ACTION>/<YYYY-MM>.json`.
 * `revision` sert au verrouillage optimiste (deux onglets / deux utilisateurs).
 */
export const cutoffDraft = pgTable(
  "cutoff_draft",
  {
    action: text().notNull(),
    month: text().notNull(),
    payload: jsonb().notNull(),
    revision: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.action, t.month] })],
);

/**
 * Registre d'idempotence des publications Pennylane (remplace pca.sqlite3 /
 * fae.sqlite3). `scope` identifie de façon stable l'écriture publiée ; un même
 * scope n'est jamais republié une fois `complete`.
 */
export const pennylanePublication = pgTable("pennylane_publication", {
  scope: text().primaryKey(),
  module: text().notNull(),
  fingerprint: text().notNull(),
  /** pending → created → complete */
  status: text().notNull(),
  remoteId: text(),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  actor: text().notNull(),
  /** Préparation publiée (charge utile et catégories), pour reprendre sans recréer. */
  prepared: jsonb(),
  /** Avancement de la vérification / des affectations analytiques par lots. */
  progress: jsonb(),
});

/** Cache de lecture Pennylane (index de factures PCA, TTL court). */
export const pennylaneReadCache = pgTable("pennylane_read_cache", {
  key: text().primaryKey(),
  payload: jsonb().notNull(),
  fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * Extraction Pennylane longue (N+1 appels) traitée par lots bornés : l'état
 * de reprise reste côté serveur (les réponses Vercel sont limitées à 4,5 Mo)
 * et le navigateur relance le lot suivant jusqu'à la fin.
 */
export const cutoffExtractionJob = pgTable("cutoff_extraction_job", {
  id: uuid().primaryKey().defaultRandom(),
  action: text().notNull(),
  month: text().notNull(),
  /** running → done | failed */
  status: text().notNull(),
  phase: text().notNull(),
  state: jsonb().notNull(),
  progress: jsonb(),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  actor: text().notNull(),
});

/**
 * Accruals FAE validés, lus par Power BI (connecteur PostgreSQL) pour mettre à
 * jour les accruals de `Fact_Revenue`. Power BI ne peut pas être écrit : cette
 * table est le point d'intégration.
 *
 * Une validation = un `validation_id` et une ligne par ligne FAE retenue. Valider
 * à nouveau le même mois marque les lignes précédentes `superseded` (jamais
 * supprimées) et insère les nouvelles `active`. Power BI ne lit que
 * `status = 'active'`. Colonnes et types : voir `docs/cutoff-pca-fae.md`.
 */
export const faeAccrual = pgTable(
  "fae_accrual",
  {
    id: uuid().primaryKey().defaultRandom(),
    validationId: uuid().notNull(),
    /** Mois de clôture AAAA-MM. */
    closingMonth: text().notNull(),
    /** Date d'accrual : fin du mois de clôture. */
    accrualDate: date().notNull(),
    /** End customer (client de la ligne FAE). */
    endCustomer: text(),
    /** Billable customer, repris de Fact_Revenue ; vide si inconnu. */
    billableCustomer: text(),
    invoiceLabel: text(),
    /** Code analytique Pennylane (Destination P&L) = Long code Fact_Revenue. */
    longCode: text(),
    shortCode: text(),
    project: text(),
    revenueCategory: text(),
    revenueSubCategory: text(),
    baseAmountExVat: money().notNull(),
    vatRate: rate(),
    amountVat: money().notNull(),
    amountIncVat: money().notNull(),
    currency: text().notNull().default("EUR"),
    periodStartDate: date(),
    periodEndDate: date(),
    /** Date de facturation prévue (défaut : fin du mois suivant la clôture). */
    invoiceDate: date(),
    /** Délai moyen de paiement du client (jours) ayant servi au calcul, vide si inconnu. */
    paymentDelayDays: integer(),
    /** Date de paiement prévue = date de facturation + délai moyen du client. */
    datePaymentExpected: date(),
    account: text(),
    /** Ligne source (grille FAE ou ligne du grand livre Pennylane). */
    source: text(),
    /** Position de la ligne dans la grille validée (1 = première). */
    lineNo: integer().notNull(),
    /** active | superseded */
    status: text().notNull().default("active"),
    validatedBy: text().notNull(),
    validatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp({ withTimezone: true }),
    supersededByValidationId: uuid(),
    /** Révision du brouillon `cutoff_draft` (FAE, mois) validé ; 0 = généré depuis le grand livre Pennylane. */
    sourceDraftRevision: integer().notNull(),
  },
  (t) => [
    index("fae_accrual_month_status_idx").on(t.closingMonth, t.status),
    index("fae_accrual_validation_idx").on(t.validationId),
  ],
);
