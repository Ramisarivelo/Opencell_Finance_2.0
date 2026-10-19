import type { IsoDate, IsoMonth } from "@/lib/core/dates";

/**
 * Contrat d'entrée du moteur de la Base de facturation.
 *
 * Équivalent typé du dictionnaire Python `{data, raw_data, errors, warnings,
 * metadata, recap}` produit par `mrr_reader.load_mrr` et par
 * `mrr_input.billing_adapter.build_billing_reader`. Deux producteurs :
 *
 * 1. l'import d'un fichier MRR .xlsx (v6 « MRR final » ou ancien v2),
 *    lu dans le navigateur (module Base de facturation) ;
 * 2. une version VALIDÉE du module « Créer / gérer mon MRR »
 *    (`src/modules/mrr`, fonction `loadBillingSourceFromMrrVersion`).
 *
 * Le moteur (`src/modules/billing`) ne dépend que de ce type.
 * Toute modification doit rester rétrocompatible pour les deux producteurs.
 */

/** Blocs d'une ligne MRR : ouverture, mouvements, clôture. */
export const MRR_ROLES = ["Opening", "Churn", "Downsell", "Upsell", "New", "Closing"] as const;
export type MrrRole = (typeof MRR_ROLES)[number];
export const PROFESSIONAL_SERVICES_BLOCK = "Professional Services" as const;
export type SourceBlock = MrrRole | typeof PROFESSIONAL_SERVICES_BLOCK;

/**
 * Une valeur mensuelle d'une ligne MRR (ligne = client × projet × produit d'un scénario).
 * Le signe est métier : Churn et Downsell négatifs, New et Upsell positifs.
 */
export type MrrSourceRecord = {
  /** Code scénario (BC, SF, MC, WC… ou code libre du module MRR). */
  scenario: string;
  endCustomer: string;
  /** Code projet MRR = « Long code » des factures Fact_Revenue (clé de reclassement). */
  projectCode: string | null;
  projectName: string | null;
  /** Produit / sous-catégorie MRR. */
  revenueSubcategory: string | null;
  /** « Licensing » pour le récurrent, « Professional Services » pour les PS. */
  revenueCategory: string | null;
  dealStatus: string | null;
  /** Monthly / Quarterly / Semi annual / Annual, ou null si inconnu. */
  billingMode: string | null;
  /** TVA de la ligne en pourcentage (« 20 », « 0 ») si connue. */
  mrrVatPercent: string | null;
  annualRenewalDate: IsoDate | null;
  billingStartDate: IsoDate | null;
  startDate: IsoDate | null;
  /** Premier jour du mois concerné. */
  period: IsoDate;
  sourceBlock: SourceBlock;
  /** Montant HT exact, chaîne décimale. */
  amount: string;
  /** Traçabilité vers la source (feuille/ligne/cellule ou version MRR). */
  sourceSheet: string;
  sourceRow: number;
  sourceId: string;
  sourceCell: string | null;
  sourceColumn: string | null;
  lineNumber: number;
  rowKey: string;
  /**
   * Module MRR uniquement (additif, facultatif) : présent sur les six enregistrements d'une ligne × mois
   * dont le MRR de clôture est négatif (avoir). `confirmed` = l'avoir a été confirmé dans le module.
   */
  negativeMrr?: { confirmed: boolean };
};

export type IssueSeverity = "ERROR" | "WARNING" | "INFO";

export type SourceIssue = {
  code: string;
  message: string;
  severity: IssueSeverity;
  /** Une anomalie bloquante empêche la génération. */
  blocking: boolean;
  sheet?: string | null;
  row?: number | null;
  field?: string | null;
  cell?: string | null;
  scenario?: string | null;
  /** Paramètres du message (mois ISO, dates ISO, nombres…) : l'interface rend le texte dans sa langue. */
  params?: Record<string, string | number>;
};

/** Récapitulatif (feuille Summary/Recap du fichier, ou recalculé pour le module MRR). */
export type RecapPeriod = { label: string; fiscalYear: number | null };
export type RecapScenario = {
  name: string;
  /** Clés « ytd », « fy26 », « fy27 »… */
  periods: Record<string, RecapPeriod>;
  /** Métrique (« Net MRR », « Upsell »…) → clé de période → valeur. */
  metrics: Record<string, Record<string, number>>;
  /** Mois de clôture YYYY-MM si connu. */
  closing: IsoMonth | null;
};
export type Recap = {
  available: boolean;
  sheet: string | null;
  scenarios: Record<string, RecapScenario>;
  source?: string;
};

export type BillingSourceMetadata = {
  /** « v6 », « v2 » (fichiers) ou « mrr_module » (module MRR). */
  format: "v6" | "v2" | "mrr_module";
  valid: boolean;
  sourceName: string;
  /** Empreinte SHA-256 de la source, pour invalider les calculs dépendants. */
  sourceSha256: string;
  /** Identifiant de la version MRR validée si la source est le module MRR. */
  sourceVersionId: string | null;
  scenarios: string[];
  scenarioLabels: Record<string, string>;
  closingMonth: IsoMonth | null;
  closingSource: string | null;
  lineCounts: Record<string, number>;
  /** Module MRR uniquement (additif, facultatif) : nombre de lignes × mois à MRR négatif, dont non confirmés. */
  negativeMrr?: { total: number; unconfirmed: number };
};

export type BillingSource = {
  records: MrrSourceRecord[];
  errors: SourceIssue[];
  warnings: SourceIssue[];
  metadata: BillingSourceMetadata;
  recap: Recap;
};
