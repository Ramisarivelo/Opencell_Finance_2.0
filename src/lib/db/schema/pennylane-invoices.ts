import {
  boolean,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

// Miroir des factures clients Pennylane (toutes, quel que soit leur statut), tenu à jour de façon
// incrémentale par une tâche planifiée. Lecture seule côté Pennylane ; aucun écran de l'application
// ne lit ces tables : elles servent à Power BI (connexion directe à Neon). Voir docs/pennylane-invoices.md.

const amount = () => numeric({ precision: 18, scale: 2 });

/** Une ligne par facture client (`GET /customer_invoices`), avoirs et brouillons compris. */
export const pennylaneInvoice = pgTable(
  "pennylane_invoice",
  {
    companyId: text().notNull(),
    /** Identifiant technique Pennylane. */
    invoiceId: text().notNull(),
    /** Numéro affiché (« Invoice ID » de Fact_Revenue). */
    invoiceNumber: text(),
    label: text(),
    status: text(),
    draft: boolean().notNull().default(false),
    creditNote: boolean().notNull().default(false),
    paid: boolean().notNull().default(false),
    customerId: text(),
    currency: text(),
    exchangeRate: numeric({ precision: 18, scale: 6 }),
    invoiceDate: date(),
    dueDate: date(),
    /** Montants dans la devise de la facture : TTC, HT, TVA, restant dû TTC. */
    amountInclVat: amount(),
    amountExVat: amount(),
    amountVat: amount(),
    remainingInclVat: amount(),
    /** Mêmes montants convertis en euros par Pennylane (`amount`, `tax`…), si fournis. */
    amountInclVatEur: amount(),
    amountVatEur: amount(),
    creditedInvoiceId: text(),
    externalReference: text(),
    /** Objet du PDF (« Note » de l'export CSV). */
    pdfInvoiceSubject: text(),
    /**
     * Date de paiement (« date paid » de l'export CSV historique) : dernier paiement de la facture
     * (`/payments`, `date` / `paid_at` / `created_at`). Nulle pour une facture non payée.
     */
    paidDate: date(),
    pennylaneCreatedAt: text(),
    pennylaneUpdatedAt: text(),
    archivedAt: text(),
    /** Réponse Pennylane complète (champs non typés ci-dessus). */
    raw: jsonb().notNull(),
    /** Lignes à relire (facture nouvelle ou modifiée depuis la dernière lecture des lignes). */
    linesStale: boolean().notNull().default(true),
    linesSyncedAt: timestamp({ withTimezone: true }),
    /** Dernier passage de la synchronisation (une resynchronisation complète retire les non revues). */
    seenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    syncedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.companyId, t.invoiceId] }),
    index("pennylane_invoice_number_idx").on(t.invoiceNumber),
    index("pennylane_invoice_date_idx").on(t.companyId, t.invoiceDate),
    index("pennylane_invoice_stale_idx").on(t.companyId, t.linesStale),
  ],
);

/** Lignes de facture (`GET /customer_invoices/:id/invoice_lines`), granularité de Fact_Revenue. */
export const pennylaneInvoiceLine = pgTable(
  "pennylane_invoice_line",
  {
    companyId: text().notNull(),
    invoiceId: text().notNull(),
    /** Identifiant Pennylane de la ligne (« Invoice Line ID » de Fact_Revenue). */
    lineId: text().notNull(),
    position: integer().notNull(),
    label: text(),
    description: text(),
    productId: text(),
    quantity: numeric({ precision: 18, scale: 6 }),
    unit: text(),
    unitPrice: numeric({ precision: 18, scale: 6 }),
    vatRate: text(),
    currency: text(),
    amountInclVat: amount(),
    amountExVat: amount(),
    amountVat: amount(),
    periodStart: date(),
    periodEnd: date(),
    raw: jsonb().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.companyId, t.lineId] }),
    index("pennylane_invoice_line_invoice_idx").on(t.companyId, t.invoiceId),
    foreignKey({
      columns: [t.companyId, t.invoiceId],
      foreignColumns: [pennylaneInvoice.companyId, pennylaneInvoice.invoiceId],
      name: "pennylane_invoice_line_invoice_fk",
    }).onDelete("cascade"),
  ],
);

/**
 * Catégories analytiques d'une facture (`GET /customer_invoices/:id/categories`). Pennylane les porte au
 * niveau de la facture (pas de la ligne) : chaque ligne hérite de la répartition, pondérée par `weight`.
 * Groupes utiles : 809382 (code projet SU… / PS…), 1891778 (Sales status).
 */
export const pennylaneInvoiceCategory = pgTable(
  "pennylane_invoice_category",
  {
    companyId: text().notNull(),
    invoiceId: text().notNull(),
    categoryId: text().notNull(),
    /** Libellé de la catégorie (code analytique métier, ex. SU… / PS…, New / Upsell…). */
    label: text(),
    /** Pondération de la répartition (1 = 100 %). */
    weight: numeric({ precision: 18, scale: 6 }),
    categoryGroupId: text(),
    analyticalCode: text(),
    raw: jsonb().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.companyId, t.invoiceId, t.categoryId] }),
    index("pennylane_invoice_category_group_idx").on(t.companyId, t.categoryGroupId),
    foreignKey({
      columns: [t.companyId, t.invoiceId],
      foreignColumns: [pennylaneInvoice.companyId, pennylaneInvoice.invoiceId],
      name: "pennylane_invoice_category_invoice_fk",
    }).onDelete("cascade"),
  ],
);

/** Clients des factures (`GET /customers/:id`), lus une fois par client. */
export const pennylaneCustomer = pgTable(
  "pennylane_customer",
  {
    companyId: text().notNull(),
    customerId: text().notNull(),
    name: text(),
    vatNumber: text(),
    /** Conditions de paiement Pennylane (`30_days`, `45_days_end_of_month`, `custom`…). */
    paymentConditions: text(),
    billingCity: text(),
    /** Code pays ISO alpha-2 de l'adresse de facturation. */
    billingCountry: text(),
    raw: jsonb().notNull(),
    syncedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.customerId] })],
);

/**
 * État de la synchronisation d'une société : filigrane `updated_at`, exécution en cours (reprise par
 * curseur entre deux appels, verrou optimiste `step`), statistiques du dernier passage.
 */
export const pennylaneInvoiceSync = pgTable("pennylane_invoice_sync", {
  companyId: text().primaryKey(),
  watermark: text(),
  /** idle | running */
  status: text().notNull().default("idle"),
  run: jsonb(),
  step: integer().notNull().default(0),
  error: text(),
  lastSyncAt: timestamp({ withTimezone: true }),
  lastFullSyncAt: timestamp({ withTimezone: true }),
  lastStats: jsonb(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
