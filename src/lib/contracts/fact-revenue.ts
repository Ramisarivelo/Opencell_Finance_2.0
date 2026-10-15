import type { IsoDate } from "@/lib/core/dates";

/**
 * Ligne de facture réelle issue de Power BI `Fact_Revenue` (TransType = "Invoice").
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
  period: string | null;
};

export type FactRevenueSnapshotInfo = {
  id: string;
  fetchedAt: string;
  fetchedBy: string;
  datasetId: string;
  rowCount: number;
  latestInvoiceDate: IsoDate | null;
};

export type FactRevenueData = {
  snapshot: FactRevenueSnapshotInfo | null;
  lines: FactRevenueLine[];
};
