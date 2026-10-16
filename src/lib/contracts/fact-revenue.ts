import type { IsoDate } from "@/lib/core/dates";

/**
 * Ligne réelle issue de Power BI `Fact_Revenue` (Source = Pennylane ou Legacy).
 * Montants et taux en chaînes décimales exactes ("1234.50", "0.2").
 *
 * Utilisée par :
 * - la Base de facturation (reclassement des lignes MRR par Long code, délais de paiement) ;
 * - le module MRR (mois réels ≤ mois de clôture, initialisation, revenus réels) ;
 * - le cut-off FAE (taux de TVA par client).
 */
export type FactRevenueLine = {
  invoiceId: string;
  invoiceLineId: string;
  endCustomer: string | null;
  billableCustomer: string | null;
  shortCode: string | null;
  longCode: string | null;
  project: string | null;
  revenueCategory: string | null;
  revenueSubCategory: string | null;
  vatRate: string | null;
  invoiceDate: IsoDate | null;
  accrualDate: IsoDate | null;
  periodStartDate: IsoDate | null;
  periodEndDate: IsoDate | null;
  dueDate: IsoDate | null;
  datePaid: IsoDate | null;
  paymentTerms: string | null;
  paymentStatus: string | null;
  baseAmountExVat: string | null;
  amountVat: string | null;
  amountIncVat: string | null;
  currency: string | null;
  dealStatus: string | null;
  salesStatus: string | null;
  scenario: string | null;
  source: string | null;
  /** Valeur brute de la colonne Period. */
  period: string | null;
  /** Nature de la ligne (colonne TransType), informatif. */
  transType?: string | null;
  /** Mois (AAAA-MM) lu dans Period (nul si illisible). */
  periodMonth?: string | null;
  /**
   * Colonne `MRR` : MRR MENSUEL de la ligne pour le mois `periodMonth` (texte converti comme DAX VALUE).
   * Source unique du MRR du module MRR : jamais recalculé depuis les montants.
   */
  mrr?: string | null;
  /**
   * Colonne `Revenue MTD` : revenu MENSUEL de la ligne pour `periodMonth` (texte converti comme DAX VALUE).
   * Source unique des Professional Services du module MRR (jamais `Base Amount Ex VAT`).
   */
  revenueMtd?: string | null;
};

export type FactRevenueSnapshotInfo = {
  id: string;
  fetchedAt: string;
  fetchedBy: string;
  datasetId: string;
  rowCount: number;
  latestInvoiceDate: IsoDate | null;
  /** La colonne MRR existait-elle dans l'extraction ? */
  hasMrrColumn?: boolean;
  /** La colonne Revenue MTD existait-elle dans l'extraction ? (faux = instantané ancien, à actualiser) */
  hasRevenueMtdColumn?: boolean;
  warnings?: string[];
  stats?: FactRevenueStats;
};

/** Statistiques d'extraction avant dédoublonnage, comparables à une requête Power BI. */
export type FactRevenueStats = {
  rawCells: {
    source: string | null;
    transType: string | null;
    scenario: string | null;
    month: string | null;
    rows: number;
    mrr: string;
  }[];
  emptyMrr: number;
  unreadableMrr: number;
  unreadablePeriod: number;
  collapsed: number;
};

export type FactRevenueData = {
  snapshot: FactRevenueSnapshotInfo | null;
  lines: FactRevenueLine[];
};

/**
 * Vue « une ligne par facture » des lignes Fact_Revenue (consommateurs facturation, FAE, retards).
 *
 * L'instantané stocke une ligne PAR PÉRIODE (une ligne de facture annuelle est répétée sur 12 `Period`).
 * Les consommateurs historiques raisonnent par facture : on retrouve leur vue d'avant (scénario
 * « Base case » seul s'il existe, une ligne par facture × ligne × montant) à la lecture, sans rien perdre
 * au stockage.
 */
export function invoiceLevelLines(rows: FactRevenueLine[]): FactRevenueLine[] {
  const hasBase = rows.some((row) => row.scenario === "Base case");
  const seen = new Set<string>();
  const out: FactRevenueLine[] = [];
  for (const row of rows) {
    if (hasBase && row.scenario !== "Base case") continue;
    const key = `${row.invoiceId}\u0000${row.invoiceLineId}\u0000${row.baseAmountExVat}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}
