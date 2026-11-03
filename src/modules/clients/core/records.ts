import type { IsoDate } from "@/lib/core/dates";
import type {
  Alias,
  BillableStatus,
  BillingFrequency,
  EndCustomerStatus,
  LineKind,
  LineStatus,
  VatRegime,
} from "./types";

/**
 * Lignes de la base telles qu'elles sont lues (une fois pour toutes) par le dépôt : entrée commune des
 * calculs purs (valeurs effectives et manques, projection vers la facturation, catalogue MRR, TVA du cut-off).
 */

export type EndRecord = {
  id: string;
  name: string;
  status: EndCustomerStatus;
  shortCode: string | null;
  groupName: string | null;
  country: string | null;
  billableId: string | null;
  notes: string | null;
  aliases: Alias[];
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
};

export type BillRecord = {
  id: string;
  name: string;
  legalName: string | null;
  status: BillableStatus;
  pennylaneId: string | null;
  country: string | null;
  city: string | null;
  currency: string;
  /** Ratio décimal normalisé (« 0.2 »). */
  vatRate: string | null;
  vatRegime: VatRegime | null;
  delay: number | null;
  notes: string | null;
  aliases: Alias[];
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
};

export type LineRecord = {
  id: string;
  endId: string;
  /** Client facturé propre à la ligne. */
  billableId: string | null;
  kind: LineKind;
  longCode: string;
  projectCode: string | null;
  projectName: string | null;
  product: string;
  frequency: BillingFrequency | null;
  firstBillingDate: IsoDate | null;
  firstBillingSource: "invoice" | "manual" | null;
  vatRate: string | null;
  delay: number | null;
  revenueCategory: string | null;
  dealStatus: string | null;
  status: LineStatus;
  notes: string | null;
  updatedAt: string;
  updatedBy: string;
};

export type ReferentialRows = { ends: EndRecord[]; billables: BillRecord[]; lines: LineRecord[] };
