import {
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/** Horodatage avec fuseau, valeur par défaut `now()`. */
export const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

/** Montant : `numeric` exact (jamais de flottant). Lu en `string`, converti avec Decimal. */
export const money = () => numeric({ precision: 18, scale: 2 });
export const rate = () => numeric({ precision: 9, scale: 6 });

/**
 * Journal d'audit commun à tous les modules (qui, quand, quoi, avant/après).
 * L'acteur est l'adresse e-mail Entra de l'utilisateur connecté.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid().primaryKey().defaultRandom(),
    at: createdAt(),
    actor: text().notNull(),
    module: text().notNull(),
    action: text().notNull(),
    entity: text().notNull(),
    entityId: text(),
    before: jsonb(),
    after: jsonb(),
  },
  (t) => [index("audit_log_entity_idx").on(t.module, t.entity, t.entityId), index().on(t.at)],
);

/**
 * Instantané local des lignes de factures Power BI `Fact_Revenue`
 * (Source = Pennylane ou Legacy). Une seule extraction est conservée ; elle sert au
 * reclassement de la Base de facturation, aux mois réels du module MRR, aux
 * délais de paiement et aux taux de TVA du cut-off FAE.
 */
export const factRevenueSnapshot = pgTable("fact_revenue_snapshot", {
  id: uuid().primaryKey().defaultRandom(),
  fetchedAt: createdAt(),
  fetchedBy: text().notNull(),
  datasetId: text().notNull(),
  rowCount: integer().notNull(),
  /** Date de facture la plus récente de l'extraction. */
  latestInvoiceDate: date(),
});

export const factRevenueLine = pgTable(
  "fact_revenue_line",
  {
    snapshotId: uuid()
      .notNull()
      .references(() => factRevenueSnapshot.id, { onDelete: "cascade" }),
    invoiceId: text().notNull(),
    invoiceLineId: text().notNull(),
    /** Discriminant de doublon quand une ligne est répétée par période. */
    seq: integer().notNull().default(0),
    endCustomer: text(),
    billableCustomer: text(),
    shortCode: text(),
    longCode: text(),
    project: text(),
    revenueCategory: text(),
    revenueSubCategory: text(),
    vatRate: rate(),
    invoiceDate: date(),
    accrualDate: date(),
    periodStartDate: date(),
    periodEndDate: date(),
    dueDate: date(),
    datePaid: date(),
    paymentTerms: text(),
    paymentStatus: text(),
    baseAmountExVat: money(),
    amountVat: money(),
    amountIncVat: money(),
    currency: text(),
    dealStatus: text(),
    salesStatus: text(),
    scenario: text(),
    source: text(),
    period: text(),
  },
  (t) => [
    primaryKey({ columns: [t.snapshotId, t.invoiceId, t.invoiceLineId, t.seq] }),
    index("fact_revenue_line_long_code_idx").on(t.longCode),
    index("fact_revenue_line_customer_idx").on(t.endCustomer),
    index("fact_revenue_line_invoice_date_idx").on(t.invoiceDate),
  ],
);

export const appSetting = pgTable("app_setting", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: createdAt(),
  updatedBy: text(),
});
