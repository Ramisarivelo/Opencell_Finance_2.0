import {
  type AnyPgColumn,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, rate } from "./shared";

/**
 * Module « Clients » : base de données clients et lignes de facturation de référence.
 *
 * - `customer` : une fiche par client (End customer). `billable_customer_id` désigne, si elle
 *   diffère, la fiche de l'entité à laquelle les factures sont adressées (Billable customer).
 *   `name_key` = `norm(name)`, unique. TVA en ratio décimal (« 0.2 » pour 20 %).
 * - `customer_alias` : autres noms du client rencontrés dans Fact_Revenue, les classeurs MRR ou
 *   Pennylane. Le rapprochement se fait par alias à la lecture : les versions MRR (figées) ne sont
 *   jamais réécrites.
 * - `customer_billing_line` : ligne de facturation de référence (MRR ou PS) d'un client, avec la
 *   date de première facturation prévue. Alimente la création des lignes MRR / PS, la Base de
 *   facturation (en lieu et place des compléments manuels), le cut-off et les exports Power BI.
 *
 * Les modifications sont journalisées dans `audit_log` (module « clients », acteur = e-mail Entra).
 */
export const customer = pgTable(
  "customer",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    /** `norm(name)` : clé de rapprochement, unique. */
    nameKey: text().notNull(),
    /** prospect | active | inactive */
    status: text().notNull().default("active"),
    /** Fiche de l'entité facturée si elle diffère du client final. */
    billableCustomerId: uuid().references((): AnyPgColumn => customer.id, { onDelete: "set null" }),
    country: text(),
    /** Code court (Short code de Fact_Revenue), préfixe des codes projet. */
    shortCode: text(),
    groupName: text(),
    currency: text().notNull().default("EUR"),
    /** Ratio décimal (« 0.2 ») ; nul = inconnu. */
    vatRate: rate(),
    /** standard | export | intra_eu | reverse_charge | exempt */
    vatRegime: text(),
    paymentDelayDays: integer(),
    /** Identifiant du client dans Pennylane (rapprochement, lecture seule). */
    pennylaneCustomerId: text(),
    notes: text(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text().notNull(),
  },
  (t) => [uniqueIndex("customer_name_key_idx").on(t.nameKey), index("customer_status_idx").on(t.status)],
);

export const customerAlias = pgTable(
  "customer_alias",
  {
    id: uuid().primaryKey().defaultRandom(),
    customerId: uuid()
      .notNull()
      .references(() => customer.id, { onDelete: "cascade" }),
    alias: text().notNull(),
    /** `norm(alias)`, unique sur toute la base : un nom ne désigne qu'un client. */
    aliasKey: text().notNull(),
    /** manual | fact_revenue | mrr | billing | import | merge */
    source: text().notNull(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
  },
  (t) => [
    uniqueIndex("customer_alias_key_idx").on(t.aliasKey),
    index("customer_alias_customer_idx").on(t.customerId),
  ],
);

export const customerBillingLine = pgTable(
  "customer_billing_line",
  {
    id: uuid().primaryKey().defaultRandom(),
    customerId: uuid()
      .notNull()
      .references(() => customer.id, { onDelete: "cascade" }),
    /** mrr | ps */
    kind: text().notNull(),
    /** Code projet MRR = « Long code » des factures Fact_Revenue (vide = niveau client). */
    projectCode: text().notNull().default(""),
    projectName: text(),
    /** Produit / sous-catégorie de revenu. */
    product: text().notNull().default(""),
    /** `norm(code projet)|norm(produit)` : unicité par client et par type. */
    lineKey: text().notNull(),
    /** Monthly | Quarterly | Semi-annual | Annual */
    frequency: text(),
    /** TVA propre à la ligne si elle diffère de celle du client (ratio décimal). */
    vatRate: rate(),
    /** Date de première facturation prévue (AAAA-MM-JJ) : ancre de la facturation tant qu'aucune facture n'existe. */
    firstBillingDate: date({ mode: "string" }),
    paymentDelayDays: integer(),
    revenueCategory: text(),
    dealStatus: text(),
    /** active | ended */
    status: text().notNull().default("active"),
    notes: text(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text().notNull(),
  },
  (t) => [
    uniqueIndex("customer_billing_line_key_idx").on(t.customerId, t.kind, t.lineKey),
    index("customer_billing_line_project_idx").on(t.projectCode),
  ],
);
