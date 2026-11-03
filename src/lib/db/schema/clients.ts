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
 * Module « Clients » : base des clients finaux, des clients facturés et des lignes de facturation.
 *
 * Deux rôles distincts, comme dans Fact_Revenue (colonnes `End customer` et `Billable customer`) :
 *
 * - `end_customer` : le client final (celui qui utilise le produit). Porte le code court (trigramme),
 *   le groupe, le pays et le client facturé principal. Les codes de facturation le désignent de
 *   façon fiable alors que son nom est parfois mal saisi dans les factures (alias).
 * - `billable_customer` : l'entité à qui les factures sont adressées (≈ client Pennylane). Porte la TVA,
 *   le délai de paiement, l'identifiant Pennylane. Un client facturé peut facturer plusieurs clients
 *   finaux, un client final peut avoir plusieurs clients facturés (surcharge au niveau de la ligne).
 * - `billing_line` : une ligne MRR ou PS = code long de facturation (SU… / PS… comme dans Fact_Revenue)
 *   × produit, rattachée à UN client final. Porte la périodicité et la première facturation prévue.
 *
 * Les noms se rapprochent par `norm()` (nom ou alias) : les versions MRR validées ne sont jamais réécrites.
 * Les modifications sont journalisées dans `audit_log` (module « clients », acteur = e-mail Entra).
 */

export const billableCustomer = pgTable(
  "billable_customer",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Nom tel qu'il figure dans la colonne `Billable customer` de Fact_Revenue. */
    name: text().notNull(),
    /** `norm(name)` : clé de rapprochement, unique. */
    nameKey: text().notNull(),
    /** Dénomination légale (Pennylane), également reconnue comme alias. */
    legalName: text(),
    /** active | inactive */
    status: text().notNull().default("active"),
    pennylaneCustomerId: text(),
    country: text(),
    city: text(),
    currency: text().notNull().default("EUR"),
    /** Ratio décimal (« 0.2 ») ; nul = inconnu. */
    vatRate: rate(),
    /** standard | export | intra_eu | reverse_charge | exempt */
    vatRegime: text(),
    /** Délai de paiement déclaré (conditions Pennylane) ; le délai observé est calculé par le moteur. */
    paymentDelayDays: integer(),
    notes: text(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text().notNull(),
  },
  (t) => [
    uniqueIndex("billable_customer_name_key_idx").on(t.nameKey),
    index("billable_customer_pennylane_idx").on(t.pennylaneCustomerId),
  ],
);

export const billableCustomerAlias = pgTable(
  "billable_customer_alias",
  {
    id: uuid().primaryKey().defaultRandom(),
    billableCustomerId: uuid()
      .notNull()
      .references(() => billableCustomer.id, { onDelete: "cascade" }),
    alias: text().notNull(),
    /** `norm(alias)`, unique : un nom ne désigne qu'un client facturé. */
    aliasKey: text().notNull(),
    /** manual | fact_revenue | mrr | billing | excel | pennylane | legacy | merge */
    source: text().notNull(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
  },
  (t) => [
    uniqueIndex("billable_customer_alias_key_idx").on(t.aliasKey),
    index("billable_customer_alias_owner_idx").on(t.billableCustomerId),
  ],
);

export const endCustomer = pgTable(
  "end_customer",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Nom du client final (colonne `End customer` de Fact_Revenue). */
    name: text().notNull(),
    nameKey: text().notNull(),
    /** Code court (trigramme) : préfixe des codes projet, ex. IDF pour IDF-FR-XXX. Peut être partagé. */
    shortCode: text(),
    groupName: text(),
    country: text(),
    /** prospect | active | inactive */
    status: text().notNull().default("active"),
    /** Client facturé principal ; une ligne peut en désigner un autre. */
    billableCustomerId: uuid().references((): AnyPgColumn => billableCustomer.id, { onDelete: "set null" }),
    notes: text(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text().notNull(),
  },
  (t) => [
    uniqueIndex("end_customer_name_key_idx").on(t.nameKey),
    index("end_customer_short_code_idx").on(t.shortCode),
    index("end_customer_billable_idx").on(t.billableCustomerId),
  ],
);

export const endCustomerAlias = pgTable(
  "end_customer_alias",
  {
    id: uuid().primaryKey().defaultRandom(),
    endCustomerId: uuid()
      .notNull()
      .references(() => endCustomer.id, { onDelete: "cascade" }),
    alias: text().notNull(),
    aliasKey: text().notNull(),
    source: text().notNull(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
  },
  (t) => [
    uniqueIndex("end_customer_alias_key_idx").on(t.aliasKey),
    index("end_customer_alias_owner_idx").on(t.endCustomerId),
  ],
);

export const billingLine = pgTable(
  "billing_line",
  {
    id: uuid().primaryKey().defaultRandom(),
    endCustomerId: uuid()
      .notNull()
      .references(() => endCustomer.id, { onDelete: "cascade" }),
    /** Client facturé propre à la ligne ; nul = celui du client final. */
    billableCustomerId: uuid().references(() => billableCustomer.id, { onDelete: "set null" }),
    /** mrr (code SU…) | ps (code PS…) */
    kind: text().notNull(),
    /** Code long de facturation tel qu'il figure dans Fact_Revenue (SUIDF-FR-XXX, PSIDF-FR-XXX…). */
    longCode: text().notNull(),
    /** Code projet de base (IDF-FR-XXX) : relie les lignes SU et PS d'un même projet. */
    projectCode: text(),
    projectName: text(),
    /** Produit / sous-catégorie de revenu (vide = non précisé). */
    product: text().notNull().default(""),
    /** `norm(code long)|norm(produit)` : unique par type. */
    lineKey: text().notNull(),
    /** Monthly | Quarterly | Semi-annual | Annual (lignes MRR). */
    frequency: text(),
    /** Première facturation prévue (AAAA-MM-JJ) : ancre tant qu'aucune facture n'existe. */
    firstBillingDate: date({ mode: "string" }),
    /** invoice (observée dans les factures) | manual (saisie, import, MRR) */
    firstBillingSource: text(),
    /** TVA propre à la ligne si elle diffère de celle du client facturé (ratio décimal). */
    vatRate: rate(),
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
    uniqueIndex("billing_line_key_idx").on(t.kind, t.lineKey),
    index("billing_line_end_customer_idx").on(t.endCustomerId),
    index("billing_line_billable_idx").on(t.billableCustomerId),
    index("billing_line_long_code_idx").on(t.longCode),
  ],
);

/**
 * Première version de la base clients (une seule table « customer » mêlant les deux rôles). Conservée en
 * lecture seule : elle alimente la construction de la nouvelle base (valeurs saisies à la main). À
 * supprimer après la recette, comme `billing_completion`.
 */
export const legacyCustomer = pgTable(
  "customer",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    nameKey: text().notNull(),
    status: text().notNull().default("active"),
    billableCustomerId: uuid().references((): AnyPgColumn => legacyCustomer.id, { onDelete: "set null" }),
    country: text(),
    shortCode: text(),
    groupName: text(),
    currency: text().notNull().default("EUR"),
    vatRate: rate(),
    vatRegime: text(),
    paymentDelayDays: integer(),
    pennylaneCustomerId: text(),
    notes: text(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text().notNull(),
  },
  (t) => [uniqueIndex("customer_name_key_idx").on(t.nameKey), index("customer_status_idx").on(t.status)],
);

export const legacyCustomerAlias = pgTable(
  "customer_alias",
  {
    id: uuid().primaryKey().defaultRandom(),
    customerId: uuid()
      .notNull()
      .references(() => legacyCustomer.id, { onDelete: "cascade" }),
    alias: text().notNull(),
    aliasKey: text().notNull(),
    source: text().notNull(),
    createdAt: createdAt(),
    createdBy: text().notNull(),
  },
  (t) => [
    uniqueIndex("customer_alias_key_idx").on(t.aliasKey),
    index("customer_alias_customer_idx").on(t.customerId),
  ],
);

export const legacyCustomerBillingLine = pgTable(
  "customer_billing_line",
  {
    id: uuid().primaryKey().defaultRandom(),
    customerId: uuid()
      .notNull()
      .references(() => legacyCustomer.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    projectCode: text().notNull().default(""),
    projectName: text(),
    product: text().notNull().default(""),
    lineKey: text().notNull(),
    frequency: text(),
    vatRate: rate(),
    firstBillingDate: date({ mode: "string" }),
    paymentDelayDays: integer(),
    revenueCategory: text(),
    dealStatus: text(),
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
