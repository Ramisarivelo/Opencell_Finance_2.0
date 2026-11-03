import type { IsoDate } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";

/**
 * Compléments saisis dans « Points à compléter » pour une ligne MRR sans facture.
 * Enregistrés en base (clé : code projet normalisé + client normalisé) et repris tant
 * qu'aucune facture n'existe : dès qu'une facture porte la donnée, elle l'emporte.
 */
export const MANUAL_FIELDS = [
  "billableCustomer",
  "vatRate",
  "paymentDelayDays",
  "revenueCategory",
  "revenueSubCategory",
  "dealStatus",
  "billingMode",
  "anchorDate",
] as const;
export type ManualField = (typeof MANUAL_FIELDS)[number];

export type ManualValues = {
  billableCustomer?: string;
  /** Ratio décimal (« 0.2 » pour 20 %). */
  vatRate?: string;
  paymentDelayDays?: number;
  revenueCategory?: string;
  revenueSubCategory?: string;
  dealStatus?: string;
  /** Monthly, Quarterly, Semi-annual, Annual. */
  billingMode?: string;
  anchorDate?: IsoDate;
};

export type ManualCompletion = {
  key: string;
  projectCode: string | null;
  customer: string;
  values: ManualValues;
  updatedAt: string;
  updatedBy: string;
  /** Vrai si l'entrée vient du référentiel clients (module « Clients ») : une clé « |client » vaut alors pour tout le client. */
  referential?: boolean;
};

export const MANUAL_LABELS: Record<ManualField, string> = {
  billableCustomer: "Client facturé",
  vatRate: "Taux de TVA",
  paymentDelayDays: "Délai de paiement (j)",
  revenueCategory: "Revenue category",
  revenueSubCategory: "Revenue sub-category",
  dealStatus: "Deal status",
  billingMode: "Périodicité",
  anchorDate: "Date d'ancrage",
};

/** Clé d'un complément : code projet normalisé + client normalisé. */
export function completionKey(
  projectCode: string | null | undefined,
  customer: string | null | undefined,
): string {
  return `${norm(projectCode)}|${norm(customer)}`;
}
