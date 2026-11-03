import type { IsoDate } from "@/lib/core/dates";

/**
 * Types d'échange du module « Clients » (serveur ↔ navigateur) : taux en chaînes décimales (ratio « 0.2 »),
 * dates ISO, aucune `Date`.
 *
 * Deux rôles distincts, comme dans Fact_Revenue : le CLIENT FINAL (`End customer`) et le CLIENT FACTURÉ
 * (`Billable customer`). La LIGNE de facturation (code long SU… / PS… × produit) relie les deux.
 */

export const END_STATUSES = ["prospect", "active", "inactive"] as const;
export type EndCustomerStatus = (typeof END_STATUSES)[number];

export const BILLABLE_STATUSES = ["active", "inactive"] as const;
export type BillableStatus = (typeof BILLABLE_STATUSES)[number];

export const VAT_REGIMES = ["standard", "export", "intra_eu", "reverse_charge", "exempt"] as const;
export type VatRegime = (typeof VAT_REGIMES)[number];

/** Mêmes valeurs que la périodicité des lignes MRR et des compléments de facturation. */
export const FREQUENCIES = ["Monthly", "Quarterly", "Semi-annual", "Annual"] as const;
export type BillingFrequency = (typeof FREQUENCIES)[number];

/** mrr = abonnement (code SU…), ps = Professional Services (code PS…). */
export const LINE_KINDS = ["mrr", "ps"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

export const LINE_STATUSES = ["active", "ended"] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

export const ALIAS_SOURCES = [
  "manual",
  "fact_revenue",
  "mrr",
  "billing",
  "excel",
  "pennylane",
  "legacy",
  "merge",
] as const;
export type AliasSource = (typeof ALIAS_SOURCES)[number];

/** Rôle d'une fiche : client final ou client facturé. */
export type Role = "end" | "billable";

export type Alias = { id: string; alias: string; source: AliasSource };

/**
 * Donnée manquante pour que la facturation prévisionnelle n'ait rien à demander :
 * - `billable` : aucun client facturé (ni sur la ligne, ni sur le client final) ;
 * - `vat` : aucune TVA (ni sur la ligne, ni sur le client facturé) ;
 * - `frequency`, `firstBilling` : lignes MRR sans périodicité ou sans première facturation.
 */
export type Gap = "billable" | "vat" | "frequency" | "firstBilling";

// ------------------------------------------------------------------------------ lignes de facturation

export type LineRow = {
  id: string;
  endCustomerId: string;
  endCustomerName: string;
  /** Client facturé PROPRE à la ligne (surcharge) ; nul = celui du client final. */
  billableCustomerId: string | null;
  /** Client facturé effectif (ligne, sinon client final). */
  effectiveBillableId: string | null;
  effectiveBillableName: string | null;
  kind: LineKind;
  /** Code long de facturation (SUIDF-FR-XXX…). */
  longCode: string;
  /** Code court de facturation : premier segment du code long (SUIDF). */
  shortCode: string;
  /** Code projet de base (IDF-FR-XXX). */
  projectCode: string | null;
  projectName: string | null;
  product: string;
  frequency: BillingFrequency | null;
  firstBillingDate: IsoDate | null;
  /** `invoice` : observée dans les factures (la facture prime) ; `manual` : saisie, import ou MRR. */
  firstBillingSource: "invoice" | "manual" | null;
  /** TVA propre à la ligne (ratio) ; nulle = celle du client facturé. */
  vatRate: string | null;
  effectiveVatRate: string | null;
  /** Délai de paiement propre à la ligne ; nul = celui du client facturé. */
  paymentDelayDays: number | null;
  effectiveDelayDays: number | null;
  revenueCategory: string | null;
  dealStatus: string | null;
  status: LineStatus;
  notes: string | null;
  gaps: Gap[];
  updatedAt: string;
  updatedBy: string;
};

export type LineFilter = {
  /** Cherche dans le client final, le client facturé, les codes, le projet et le produit. */
  search?: string;
  kind?: LineKind;
  status?: LineStatus;
  /** `any` = lignes avec au moins une donnée manquante. */
  gap?: Gap | "any";
  endCustomerId?: string;
  billableCustomerId?: string;
  offset?: number;
  limit?: number;
};

export type LinesPage = { rows: LineRow[]; total: number; offset: number };

/** Champs modifiables en place (tableau) ou en masse. Seuls les champs présents sont modifiés. */
export type LinePatch = {
  frequency?: BillingFrequency | null;
  firstBillingDate?: IsoDate | null;
  /** Saisie libre (« 20 », « 20 % », « 0.2 ») ; nulle = reprendre la TVA du client facturé. */
  vatRate?: string | null;
  paymentDelayDays?: number | null;
  /** Nul = reprendre le client facturé du client final. */
  billableCustomerId?: string | null;
  status?: LineStatus;
  dealStatus?: string | null;
  revenueCategory?: string | null;
};

/** Identité d'une ligne (création ou modification). */
export type LineIdentityInput = {
  endCustomerId: string;
  kind: LineKind;
  longCode: string;
  projectCode: string | null;
  projectName: string | null;
  product: string;
  notes: string | null;
};

// ------------------------------------------------------------------------------ clients finaux

export type EndCustomerSummary = {
  id: string;
  name: string;
  status: EndCustomerStatus;
  /** Code court (trigramme) du client : IDF, WOR… */
  shortCode: string | null;
  groupName: string | null;
  country: string | null;
  billableCustomerId: string | null;
  billableName: string | null;
  aliasNames: string[];
  /** Codes courts de facturation de ses lignes (SUIDF, PSIDF…). */
  codes: string[];
  mrrLines: number;
  psLines: number;
  /** Lignes actives avec au moins une donnée manquante. */
  gapLines: number;
  updatedAt: string;
  updatedBy: string;
};

export type EndCustomerDetail = EndCustomerSummary & {
  notes: string | null;
  aliases: Alias[];
  createdAt: string;
};

export type EndCustomerInput = {
  name: string;
  status: EndCustomerStatus;
  shortCode: string | null;
  groupName: string | null;
  country: string | null;
  billableCustomerId: string | null;
  notes: string | null;
};

// ------------------------------------------------------------------------------ clients facturés

export type BillableSummary = {
  id: string;
  name: string;
  legalName: string | null;
  status: BillableStatus;
  pennylaneCustomerId: string | null;
  country: string | null;
  vatRate: string | null;
  vatRegime: VatRegime | null;
  /** Délai de paiement DÉCLARÉ (conditions Pennylane) ; le délai observé est calculé par le moteur. */
  paymentDelayDays: number | null;
  aliasNames: string[];
  /** Clients finaux qu'il facture (client facturé principal ou par ligne). */
  endCustomerNames: string[];
  lineCount: number;
  gaps: Gap[];
  updatedAt: string;
  updatedBy: string;
};

export type BillableDetail = BillableSummary & {
  city: string | null;
  currency: string;
  notes: string | null;
  aliases: Alias[];
  endCustomers: { id: string; name: string }[];
  createdAt: string;
};

export type BillableInput = {
  name: string;
  legalName: string | null;
  status: BillableStatus;
  pennylaneCustomerId: string | null;
  country: string | null;
  city: string | null;
  currency: string;
  /** Saisie libre (« 20 », « 20 % », « 0.2 ») : normalisée en ratio par le serveur. */
  vatRate: string | null;
  vatRegime: VatRegime | null;
  paymentDelayDays: number | null;
  notes: string | null;
};

// ------------------------------------------------------------------------------ état d'ensemble

export type ClientsState = {
  endCustomers: EndCustomerSummary[];
  billables: BillableSummary[];
  /** Groupes de fiches au nom proche (identifiants), à relire pour fusion. */
  duplicates: { end: string[][]; billable: string[][] };
  /** Clients des versions MRR qu'aucun client final ne reconnaît (nom ni alias). */
  unmatchedMrrClients: string[];
  lineCount: number;
  /** Lignes actives avec au moins une donnée manquante. */
  gapLines: number;
  /** Dernier instantané Fact_Revenue stocké (base de la construction). */
  snapshot: { fetchedAt: string; rowCount: number } | null;
};

/** Résultat d'une action serveur : l'erreur est un message déjà traduit (jamais levée, pour survivre à la production). */
export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

export type InvoiceVatHint = { rate: string; invoiceDate: string | null; invoiceId: string | null };

// ------------------------------------------------------------------------------ construction de la base

/** Sources de la construction : Fact_Revenue est la base, les autres l'enrichissent. */
export type BuildSources = {
  /** Dernier instantané Fact_Revenue (clients, codes, clients facturés, TVA, périodicités observées). */
  facts: boolean;
  /** Lignes MRR et PS des versions MRR (clients à venir, périodicité, TVA, date de début). */
  mrr: boolean;
  /** Compléments saisis dans « Points à compléter » (`billing_completion`). */
  billing: boolean;
  /** Première version de la base clients : seules les fiches modifiées à la main sont reprises. */
  legacy: boolean;
};

export type AnomalyCode =
  /** Nom de client final créé depuis Fact_Revenue : aucun code ni classeur ne le désigne. */
  | "END_FROM_NAME"
  /** Nom saisi en client final alors qu'il désigne un client facturé (le vrai client final vient du code). */
  | "END_NAME_IS_BILLABLE"
  /** Nom déjà attribué à un autre client final : alias ignoré. */
  | "ALIAS_CONFLICT"
  /** Code long absent du classeur et ne commençant ni par SU ni par PS : ignoré. */
  | "OUT_OF_SCOPE"
  /** Code long déjà rattaché à un autre client final : ligne ignorée. */
  | "CODE_OWNER_CONFLICT"
  /** Client facturé sans identifiant Pennylane. */
  | "BILLABLE_NO_PENNYLANE"
  /** Client facturé qui ne facture aucun client final. */
  | "BILLABLE_UNUSED";

export type Anomaly = { code: AnomalyCode; count: number; examples: string[] };

export type ApplyStats = {
  endCreated: number;
  endUpdated: number;
  billableCreated: number;
  billableUpdated: number;
  aliasesAdded: number;
  linesCreated: number;
  linesUpdated: number;
  /** Alias ou lignes ignorés car déjà attribués à une autre fiche. */
  conflicts: string[];
};

export type BuildPreview = {
  stats: ApplyStats;
  anomalies: Anomaly[];
  /** Volumes lus dans chaque source (`null` = source non demandée ou indisponible). */
  read: {
    facts: { lines: number; fetchedAt: string | null } | null;
    mrr: { lines: number } | null;
    billing: { rows: number } | null;
    legacy: { customers: number; edited: number } | null;
    dimension: { endCustomers: number; projects: number; billables: number } | null;
  };
};
