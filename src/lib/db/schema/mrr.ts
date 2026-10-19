import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, money } from "./shared";

/**
 * Module « Créer / gérer mon MRR ».
 *
 * - `mrr` : famille de versions créée pour un mois de clôture (YYYY-MM). Plusieurs
 *   familles peuvent exister pour un même mois. Les mois ≤ clôture sont réels
 *   (factures Fact_Revenue), les suivants sont prévisionnels.
 * - `mrr_version` : versions successives (v1, v2…). Plusieurs brouillons (DRAFT) peuvent
 *   coexister ; une version VALIDATED est figée ; ARCHIVED la retire des listes.
 *   `closing_month` (nullable) porte la clôture propre à la version, modifiable en
 *   brouillon ; nul = `mrr.closing_month`.
 *   `revision` sert au verrouillage optimiste (deux onglets / deux utilisateurs).
 * - `mrr_scenario`, `mrr_line`, `mrr_value`, `mrr_ps_row` : contenu d'une version
 *   (copié à la création d'un brouillon depuis une version validée).
 * - `mrr_change` : journal des modifications (acteur = e-mail Entra).
 */
export const mrr = pgTable("mrr", {
  id: uuid().primaryKey().defaultRandom(),
  /** Mois de clôture d'origine de la famille (plusieurs familles possibles pour un même mois). */
  closingMonth: text().notNull(),
  createdAt: createdAt(),
  createdBy: text().notNull(),
});

export const mrrVersion = pgTable(
  "mrr_version",
  {
    id: uuid().primaryKey().defaultRandom(),
    mrrId: uuid()
      .notNull()
      .references(() => mrr.id, { onDelete: "cascade" }),
    number: integer().notNull(),
    /** DRAFT → VALIDATED → ARCHIVED */
    status: text().notNull(),
    revision: integer().notNull().default(1),
    parentVersionId: uuid(),
    /** Libellé libre de la version (facultatif). */
    label: text(),
    /** Clôture propre à la version (modifiable en brouillon) ; nul = `mrr.closing_month`. */
    closingMonth: text(),
    /** Origine du contenu : fact_revenue, import, roll_forward, copy. */
    origin: text().notNull(),
    note: text(),
    horizonStart: text().notNull(),
    horizonEnd: text().notNull(),
    /** Provenance des mois réels : fact_revenue, import ou none. */
    actualsSource: text().notNull(),
    actualsSyncedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    createdBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text().notNull(),
    validatedAt: timestamp({ withTimezone: true }),
    validatedBy: text(),
  },
  (t) => [uniqueIndex("mrr_version_number_idx").on(t.mrrId, t.number)],
);

export const mrrScenario = pgTable(
  "mrr_scenario",
  {
    id: uuid().primaryKey().defaultRandom(),
    versionId: uuid()
      .notNull()
      .references(() => mrrVersion.id, { onDelete: "cascade" }),
    code: text().notNull(),
    label: text().notNull(),
    position: integer().notNull(),
  },
  (t) => [uniqueIndex("mrr_scenario_code_idx").on(t.versionId, t.code)],
);

/** Ligne MRR = Client × Projet (Long code) × Produit d'un scénario. */
export const mrrLine = pgTable(
  "mrr_line",
  {
    id: uuid().primaryKey().defaultRandom(),
    versionId: uuid()
      .notNull()
      .references(() => mrrVersion.id, { onDelete: "cascade" }),
    scenarioId: uuid()
      .notNull()
      .references(() => mrrScenario.id, { onDelete: "cascade" }),
    client: text().notNull(),
    projectCode: text().notNull(),
    /** Nom du projet (« Project Name » du classeur, « Project » de Fact_Revenue). */
    projectName: text(),
    product: text().notNull(),
    /** Date de début / d'ancrage de facturation (AAAA-MM-JJ), colonne « Start date ». */
    startDate: text(),
    /** Monthly / Quarterly / Semi-annual / Annual */
    frequency: text().notNull(),
    /** 0 ou 20 (points de pourcentage), null si inconnu. */
    vatPercent: numeric({ precision: 5, scale: 2 }),
    /** fact_revenue, import, manual */
    origin: text().notNull(),
    position: integer().notNull(),
  },
  (t) => [index("mrr_line_version_idx").on(t.versionId, t.scenarioId)],
);

/** MRR mensuel d'une ligne (clôture du mois). Absent = 0 dans l'horizon. */
export const mrrValue = pgTable(
  "mrr_value",
  {
    lineId: uuid()
      .notNull()
      .references(() => mrrLine.id, { onDelete: "cascade" }),
    versionId: uuid()
      .notNull()
      .references(() => mrrVersion.id, { onDelete: "cascade" }),
    month: text().notNull(),
    amount: money().notNull(),
  },
  (t) => [
    uniqueIndex("mrr_value_line_month_idx").on(t.lineId, t.month),
    index("mrr_value_version_idx").on(t.versionId),
  ],
);

/** Professional Services : montant HT par client / projet / produit / mois. */
export const mrrPsRow = pgTable(
  "mrr_ps_row",
  {
    id: uuid().primaryKey().defaultRandom(),
    versionId: uuid()
      .notNull()
      .references(() => mrrVersion.id, { onDelete: "cascade" }),
    scenarioId: uuid()
      .notNull()
      .references(() => mrrScenario.id, { onDelete: "cascade" }),
    client: text().notNull(),
    projectCode: text(),
    projectName: text(),
    product: text(),
    month: text().notNull(),
    amount: money().notNull(),
    vatPercent: numeric({ precision: 5, scale: 2 }),
    /** fact_revenue, import, manual */
    source: text().notNull(),
    sourceSheet: text(),
    sourceCell: text(),
  },
  (t) => [index("mrr_ps_row_version_idx").on(t.versionId, t.scenarioId)],
);

/** Journal des modifications d'une version (avant / après dans `detail`). */
export const mrrChange = pgTable(
  "mrr_change",
  {
    id: uuid().primaryKey().defaultRandom(),
    mrrId: uuid()
      .notNull()
      .references(() => mrr.id, { onDelete: "cascade" }),
    versionId: uuid().references(() => mrrVersion.id, { onDelete: "set null" }),
    versionNumber: integer(),
    at: createdAt(),
    actor: text().notNull(),
    kind: text().notNull(),
    summary: text().notNull(),
    detail: jsonb(),
  },
  (t) => [index("mrr_change_mrr_idx").on(t.mrrId, t.at)],
);

/**
 * Instantané des lignes PRÉVISIONNELLES de Power BI `Fact_Revenue` (Source différente de
 * Pennylane / Legacy : prévisions, accruals…). Séparé de `fact_revenue_snapshot` (lignes réelles)
 * pour que la facturation, la FAE et les retards ne voient jamais de prévision. Une seule extraction
 * est conservée. Sert à initialiser les mois de prévision d'un MRR « à partir de Power BI ».
 */
export const factForecastSnapshot = pgTable("fact_forecast_snapshot", {
  id: uuid().primaryKey().defaultRandom(),
  fetchedAt: createdAt(),
  fetchedBy: text().notNull(),
  datasetId: text().notNull(),
  rowCount: integer().notNull(),
  /** La colonne `MRR` existe-t-elle dans Fact_Revenue ? */
  hasMrrColumn: boolean().notNull().default(false),
  /** La colonne `Revenue MTD` a-t-elle été extraite ? (sinon les Professional Services ne sont pas calculables) */
  hasRevenueMtdColumn: boolean().notNull().default(false),
  /** Découverte : valeurs distinctes Source / TransType / Scenario avec effectifs (toute la table). */
  discovery: jsonb(),
  /** Avertissements d'extraction (périodes illisibles, colonnes absentes…). */
  warnings: jsonb(),
});

export const factForecastLine = pgTable(
  "fact_forecast_line",
  {
    snapshotId: uuid()
      .notNull()
      .references(() => factForecastSnapshot.id, { onDelete: "cascade" }),
    seq: integer().notNull(),
    source: text(),
    transType: text(),
    scenario: text(),
    /** Valeur brute de la colonne Period. */
    period: text(),
    /** Mois (AAAA-MM) lu dans Period, nul si illisible. */
    periodMonth: text(),
    endCustomer: text(),
    billableCustomer: text(),
    shortCode: text(),
    longCode: text(),
    project: text(),
    revenueCategory: text(),
    revenueSubCategory: text(),
    dealStatus: text(),
    salesStatus: text(),
    /** Colonne MRR (texte dans le modèle, converti comme DAX VALUE) ; nul si absente ou illisible. */
    mrr: numeric({ precision: 18, scale: 2 }),
    /** Colonne `Revenue MTD` (texte dans le modèle, converti comme DAX VALUE) : source des Professional Services. */
    revenueMtd: numeric({ precision: 18, scale: 2 }),
    baseAmountExVat: money(),
    invoiceDate: date(),
    periodStartDate: date(),
    periodEndDate: date(),
  },
  (t) => [
    primaryKey({ columns: [t.snapshotId, t.seq] }),
    index("fact_forecast_line_scenario_idx").on(t.snapshotId, t.scenario),
  ],
);

/**
 * Confirmation « c'est un avoir » d'un MRR négatif (version × scénario × ligne × mois).
 * La clé métier est l'identité de la ligne (code scénario, client, code projet, produit) et non son
 * identifiant : une copie de version ou un remplacement de contenu conserve ainsi la confirmation.
 * Elle n'est valable que tant que le montant de la cellule est égal à `amount` (confirmation caduque
 * sinon ; la ligne reste en base, ce qui permet à « Annuler » de la rétablir).
 */
export const mrrNegativeAck = pgTable(
  "mrr_negative_ack",
  {
    id: uuid().primaryKey().defaultRandom(),
    versionId: uuid()
      .notNull()
      .references(() => mrrVersion.id, { onDelete: "cascade" }),
    scenarioCode: text().notNull(),
    client: text().notNull(),
    projectCode: text().notNull(),
    product: text().notNull(),
    month: text().notNull(),
    /** Montant négatif confirmé. */
    amount: money().notNull(),
    note: text(),
    confirmedBy: text().notNull(),
    confirmedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("mrr_negative_ack_cell_idx").on(
      t.versionId,
      t.scenarioCode,
      t.client,
      t.projectCode,
      t.product,
      t.month,
    ),
  ],
);
