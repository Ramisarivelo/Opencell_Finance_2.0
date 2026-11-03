import type { IsoDate } from "@/lib/core/dates";
import type {
  AliasSource,
  BillableStatus,
  BillingFrequency,
  EndCustomerStatus,
  LineKind,
  LineStatus,
  VatRegime,
} from "./types";

/**
 * Contenu à écrire dans la base : le résultat de la construction (`model.ts`) comme celui de la lecture
 * d'un classeur plat (`excel.ts`). Les liens se font par NOM (client final, client facturé) : le dépôt les
 * résout par nom ou alias. Calcul pur, sans accès base.
 */

export type SeedAlias = { alias: string; source: AliasSource };

export type SeedBillable = {
  name: string;
  legalName?: string | null;
  status?: BillableStatus;
  pennylaneCustomerId?: string | null;
  country?: string | null;
  city?: string | null;
  currency?: string | null;
  /** Ratio décimal (« 0.2 »). */
  vatRate?: string | null;
  vatRegime?: VatRegime | null;
  paymentDelayDays?: number | null;
  notes?: string | null;
  aliases: SeedAlias[];
};

export type SeedEnd = {
  name: string;
  shortCode?: string | null;
  groupName?: string | null;
  country?: string | null;
  status?: EndCustomerStatus;
  /** Nom du client facturé principal. */
  billable?: string | null;
  notes?: string | null;
  aliases: SeedAlias[];
};

export type SeedLine = {
  /** Nom du client final propriétaire de la ligne. */
  endCustomer: string;
  /** Nom du client facturé propre à la ligne ; nul = celui du client final. */
  billable: string | null;
  kind: LineKind;
  longCode: string;
  projectCode?: string | null;
  projectName?: string | null;
  product: string;
  frequency?: BillingFrequency | null;
  firstBillingDate?: IsoDate | null;
  firstBillingSource?: "invoice" | "manual" | null;
  vatRate?: string | null;
  paymentDelayDays?: number | null;
  revenueCategory?: string | null;
  dealStatus?: string | null;
  status?: LineStatus;
  notes?: string | null;
};

export type ReferentialSeed = {
  endCustomers: SeedEnd[];
  billables: SeedBillable[];
  lines: SeedLine[];
};

export const EMPTY_SEED: ReferentialSeed = { endCustomers: [], billables: [], lines: [] };
