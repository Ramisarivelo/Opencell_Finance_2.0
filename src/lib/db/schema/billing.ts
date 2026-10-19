// Tables du module « billing ».
import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  pgView,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import type { ManualValues } from "@/modules/billing/engine/reference/manual";

export const billingCompletion = pgTable("billing_completion", {
  key: text().primaryKey(),
  projectCode: text(),
  customer: text().notNull(),
  values: jsonb().$type<ManualValues>().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedBy: text().notNull(),
});

/** Options de génération mémorisées avec chaque publication. */
export type BillingRunOptions = {
  scenarios: string[];
  paymentDelayMode: "customer" | "global";
  strict: boolean;
};

/**
 * Publication de la Base de facturation (Revenue.xlsx) vers Neon.
 * `pending` : lignes en cours de réception ; `active` : publication courante du mois de clôture ;
 * `superseded` : remplacée par une publication plus récente (jamais supprimée).
 */
export const billingRevenueRun = pgTable(
  "billing_revenue_run",
  {
    /** Identifiant généré par le navigateur : garantit l'idempotence des appels. */
    id: uuid().primaryKey(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: text().notNull(),
    closingMonth: text().notNull(),
    /** « mrr_version » (version validée) ou « import » (classeur lu dans le navigateur). */
    sourceKind: text().notNull(),
    /** Identifiant de version validée, ou nom du fichier importé. */
    sourceRef: text().notNull(),
    sourceSha256: text(),
    options: jsonb().$type<BillingRunOptions>().notNull(),
    status: text().$type<"pending" | "active" | "superseded">().notNull().default("pending"),
    rowCount: integer().notNull().default(0),
    editedRowCount: integer().notNull().default(0),
    committedAt: timestamp({ withTimezone: true }),
    supersededAt: timestamp({ withTimezone: true }),
    notes: text(),
  },
  (t) => [index("billing_revenue_run_month_idx").on(t.closingMonth, t.status)],
);

/** Une ligne par ligne de prévision générée : les 30 colonnes de Revenue.xlsx. */
export const billingRevenueLine = pgTable(
  "billing_revenue_line",
  {
    runId: uuid()
      .notNull()
      .references(() => billingRevenueRun.id, { onDelete: "cascade" }),
    lineNo: integer().notNull(),
    scenario: text().notNull(),
    endCustomer: text(),
    billableCustomer: text(),
    shortCode: text(),
    longCode: text(),
    project: text(),
    transType: text(),
    invoiceId: date({ mode: "string" }),
    vatRate: numeric({ precision: 9, scale: 6 }),
    invoiceLineId: text(),
    source: text(),
    revenueCategory: text(),
    revenueSubCategory: text(),
    invoiceDate: date({ mode: "string" }),
    accrualDate: date({ mode: "string" }),
    periodStartDate: date({ mode: "string" }),
    periodEndDate: date({ mode: "string" }),
    paymentTerms: text(),
    dueDate: date({ mode: "string" }),
    paymentStatus: text(),
    datePaid: date({ mode: "string" }),
    datePaymentExpected: date({ mode: "string" }),
    badDebtStatus: text(),
    badDebtTransferDate: date({ mode: "string" }),
    currency: text(),
    baseAmountExVat: numeric({ precision: 18, scale: 2 }),
    amountIncVat: numeric({ precision: 18, scale: 2 }),
    amountVat: numeric({ precision: 18, scale: 2 }),
    dealStatus: text(),
    salesStatus: text(),
    note: text(),
    /** Vrai si la ligne a été modifiée dans l'explorateur avant publication. */
    edited: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("billing_revenue_line_run_line_uq").on(t.runId, t.lineNo),
    index("billing_revenue_line_scenario_idx").on(t.runId, t.scenario),
  ],
);

/**
 * Lecture pour Power BI : dernière publication ACTIVE par mois de clôture × scénario,
 * toutes les colonnes de Revenue.xlsx et les métadonnées de la publication.
 * Une publication active remplace la précédente du même mois (voir `commitRun`).
 */
export const billingRevenueActive = pgView("billing_revenue_active", {
  runId: uuid().notNull(),
  runCreatedAt: timestamp({ withTimezone: true }).notNull(),
  runCreatedBy: text().notNull(),
  closingMonth: text().notNull(),
  sourceKind: text().notNull(),
  sourceRef: text().notNull(),
  lineNo: integer().notNull(),
  scenario: text().notNull(),
  endCustomer: text(),
  billableCustomer: text(),
  shortCode: text(),
  longCode: text(),
  project: text(),
  transType: text(),
  invoiceId: date({ mode: "string" }),
  vatRate: numeric({ precision: 9, scale: 6 }),
  invoiceLineId: text(),
  source: text(),
  revenueCategory: text(),
  revenueSubCategory: text(),
  invoiceDate: date({ mode: "string" }),
  accrualDate: date({ mode: "string" }),
  periodStartDate: date({ mode: "string" }),
  periodEndDate: date({ mode: "string" }),
  paymentTerms: text(),
  dueDate: date({ mode: "string" }),
  paymentStatus: text(),
  datePaid: date({ mode: "string" }),
  datePaymentExpected: date({ mode: "string" }),
  badDebtStatus: text(),
  badDebtTransferDate: date({ mode: "string" }),
  currency: text(),
  baseAmountExVat: numeric({ precision: 18, scale: 2 }),
  amountIncVat: numeric({ precision: 18, scale: 2 }),
  amountVat: numeric({ precision: 18, scale: 2 }),
  dealStatus: text(),
  salesStatus: text(),
  note: text(),
  edited: boolean().notNull(),
}).as(
  sql`select r.id as run_id, r.created_at as run_created_at, r.created_by as run_created_by,
    r.closing_month, r.source_kind, r.source_ref,
    l.line_no, l.scenario, l.end_customer, l.billable_customer, l.short_code, l.long_code, l.project,
    l.trans_type, l.invoice_id, l.vat_rate, l.invoice_line_id, l.source, l.revenue_category,
    l.revenue_sub_category, l.invoice_date, l.accrual_date, l.period_start_date, l.period_end_date,
    l.payment_terms, l.due_date, l.payment_status, l.date_paid, l.date_payment_expected,
    l.bad_debt_status, l.bad_debt_transfer_date, l.currency, l.base_amount_ex_vat, l.amount_inc_vat,
    l.amount_vat, l.deal_status, l.sales_status, l.note, l.edited
  from billing_revenue_line l
  join billing_revenue_run r on r.id = l.run_id
  where r.status = 'active'
    and r.id = (
      select r2.id from billing_revenue_run r2
      where r2.status = 'active' and r2.closing_month = r.closing_month
        and exists (select 1 from billing_revenue_line l2 where l2.run_id = r2.id and l2.scenario = l.scenario)
      order by r2.committed_at desc nulls last, r2.created_at desc limit 1
    )`,
);
