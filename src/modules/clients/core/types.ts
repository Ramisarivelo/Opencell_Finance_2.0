import type { IsoDate } from "@/lib/core/dates";

/**
 * Types d'échange du module « Clients » (serveur ↔ navigateur) : montants et taux en chaînes
 * décimales, dates ISO, aucune `Date`.
 */

export const CUSTOMER_STATUSES = ["prospect", "active", "inactive"] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

export const VAT_REGIMES = ["standard", "export", "intra_eu", "reverse_charge", "exempt"] as const;
export type VatRegime = (typeof VAT_REGIMES)[number];

/** Mêmes valeurs que la périodicité des lignes MRR et des compléments de facturation. */
export const FREQUENCIES = ["Monthly", "Quarterly", "Semi-annual", "Annual"] as const;
export type BillingFrequency = (typeof FREQUENCIES)[number];

export const LINE_KINDS = ["mrr", "ps"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

export const LINE_STATUSES = ["active", "ended"] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

export const ALIAS_SOURCES = ["manual", "fact_revenue", "mrr", "billing", "import", "merge"] as const;
export type AliasSource = (typeof ALIAS_SOURCES)[number];

export type CustomerAlias = { id: string; alias: string; source: AliasSource };

export type BillingLine = {
  id: string;
  customerId: string;
  kind: LineKind;
  /** Vide = ligne de niveau client. */
  projectCode: string;
  projectName: string | null;
  product: string;
  frequency: BillingFrequency | null;
  /** Ratio décimal propre à la ligne (« 0.2 »), nul = celui du client. */
  vatRate: string | null;
  firstBillingDate: IsoDate | null;
  paymentDelayDays: number | null;
  revenueCategory: string | null;
  dealStatus: string | null;
  status: LineStatus;
  notes: string | null;
  updatedAt: string;
  updatedBy: string;
};

export type Customer = {
  id: string;
  name: string;
  status: CustomerStatus;
  billableCustomerId: string | null;
  billableCustomerName: string | null;
  country: string | null;
  shortCode: string | null;
  groupName: string | null;
  currency: string;
  vatRate: string | null;
  vatRegime: VatRegime | null;
  paymentDelayDays: number | null;
  pennylaneCustomerId: string | null;
  notes: string | null;
  aliases: CustomerAlias[];
  lines: BillingLine[];
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
};

/** Champ manquant d'une fiche, pour les indicateurs d'incomplétude. */
export type Gap = "vat" | "firstBilling" | "frequency" | "projectCode";

/** Données saisies pour créer ou modifier un client. */
export type CustomerInput = {
  name: string;
  status: CustomerStatus;
  billableCustomerId: string | null;
  country: string | null;
  shortCode: string | null;
  groupName: string | null;
  currency: string;
  /** Saisie libre (« 20 », « 20 % », « 0.2 ») : normalisée en ratio par le serveur. */
  vatRate: string | null;
  vatRegime: VatRegime | null;
  paymentDelayDays: number | null;
  pennylaneCustomerId: string | null;
  notes: string | null;
};

export type BillingLineInput = {
  kind: LineKind;
  projectCode: string;
  projectName: string | null;
  product: string;
  frequency: BillingFrequency | null;
  vatRate: string | null;
  firstBillingDate: IsoDate | null;
  paymentDelayDays: number | null;
  revenueCategory: string | null;
  dealStatus: string | null;
  status: LineStatus;
  notes: string | null;
};

/** Ligne de la liste (légère : la fiche complète est lue à la demande). */
export type CustomerSummary = {
  id: string;
  name: string;
  status: CustomerStatus;
  vatRate: string | null;
  vatRegime: VatRegime | null;
  paymentDelayDays: number | null;
  billableCustomerName: string | null;
  /** Noms alternatifs et codes projet : servent à la recherche. */
  aliasNames: string[];
  projectCodes: string[];
  mrrLines: number;
  psLines: number;
  /** Plus proche première facturation à venir (ou la plus récente connue). */
  nextFirstBilling: string | null;
  gaps: Gap[];
  updatedAt: string;
  updatedBy: string;
};

export type ClientsState = {
  customers: CustomerSummary[];
  /** Groupes de fiches au nom proche (identifiants), à relire pour fusion. */
  duplicates: string[][];
  /** Clients des versions MRR sans fiche : à créer ou à rattacher à une fiche. */
  unmatchedMrrClients: string[];
};

/** Résultat d'une action serveur : l'erreur est un message déjà traduit (jamais levée, pour survivre à la production). */
export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

export type SeedSource = "facts" | "mrr" | "billing";
export type SeedPreview = {
  customersCreated: number;
  customersUpdated: number;
  aliasesAdded: number;
  linesCreated: number;
  linesUpdated: number;
  aliasConflicts: string[];
};

export type InvoiceVatHint = { rate: string; invoiceDate: string | null; invoiceId: string | null };
