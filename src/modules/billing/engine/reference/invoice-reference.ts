import type { FactRevenueLine, FactRevenueSnapshotInfo } from "@/lib/contracts/fact-revenue";
import { addDays, diffDays, type IsoDate, monthOf, parts, todayParis } from "@/lib/core/dates";
import { D, toDecimal } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { MODE_FOR_MONTHS } from "../frequency";

/**
 * Référence de reclassement construite depuis les factures réelles Fact_Revenue
 * (remplace le référentiel Forecast Excel de l'ancienne application).
 *
 * Clés de rapprochement, par priorité :
 * 1. code projet MRR = Long code de la facture, et même sous-catégorie (normalisés) ;
 * 2. code projet seul ;
 * 3. repli : End customer + sous-catégorie (services v2 : End customer + catégorie « services »).
 *
 * Pour chaque clé, la facture la PLUS RÉCENTE (date de facture, puis n° de facture)
 * fournit chaque champ ; si elle ne le porte pas, la précédente qui le porte est
 * utilisée. La périodicité et l'ancrage sont déduits des factures de la clé (1).
 *
 * Calcul pur (navigateur ou serveur) ; seul le résultat compact part au navigateur.
 */

export type InvoiceProfile = {
  invoiceCount: number;
  latestInvoiceDate: IsoDate | null;
  latestInvoiceId: string | null;
  endCustomer: string | null;
  billableCustomer: string | null;
  /** Taux de TVA en ratio décimal (« 0.2 »). */
  vatRate: string | null;
  revenueCategory: string | null;
  revenueSubCategory: string | null;
  /** Sous-catégories distinctes des factures de la clé (une seule = sans ambiguïté). */
  subCategories: string[];
  shortCode: string | null;
  longCode: string | null;
  project: string | null;
  dealStatus: string | null;
  salesStatus: string | null;
  paymentTerms: string | null;
  /** Périodicité déduite des factures (Monthly, Quarterly, Semi-annual, Annual) ou `null`. */
  inferredMode: string | null;
  /** Date d'ancrage : début de période (sinon date) de la facture la plus récente. */
  anchorDate: IsoDate | null;
  /** Explication de la déduction, affichée dans les alertes et l'interface. */
  inference: string | null;
  /** Même explication, structurée (dates ISO, mois) pour être rendue dans la langue de l'interface. */
  inferenceDetail?: InferenceDetail | null;
};

export type InferenceDetail =
  | { kind: "period"; start: IsoDate; end: IsoDate; months: number }
  | { kind: "gap"; from: string; to: string; gap: number }
  | { kind: "last"; date: IsoDate };

export type PaymentDelays = {
  /** Délai moyen en jours par End customer normalisé (`norm`). */
  lookup: Record<string, number>;
  globalDays: number | null;
  observations: number;
  customers: number;
};

export type CustomerHint = {
  endCustomer: string;
  billableCustomer: string | null;
  vatRate: string | null;
  paymentTerms: string | null;
};

export type InvoiceReference = {
  snapshot: FactRevenueSnapshotInfo | null;
  invoiceLines: number;
  byCodeSub: Record<string, InvoiceProfile>;
  byCode: Record<string, InvoiceProfile>;
  byCustomerSub: Record<string, InvoiceProfile>;
  byCustomerServices: Record<string, InvoiceProfile>;
  /** Valeurs habituelles d'un client (suggestions dans « Points à compléter », jamais appliquées seules). */
  customerHints: Record<string, CustomerHint>;
  delays: PaymentDelays;
};

export const EMPTY_REFERENCE: InvoiceReference = {
  snapshot: null,
  invoiceLines: 0,
  byCodeSub: {},
  byCode: {},
  byCustomerSub: {},
  byCustomerServices: {},
  customerHints: {},
  delays: { lookup: {}, globalDays: null, observations: 0, customers: 0 },
};

export function codeSubKey(code: unknown, sub: unknown): string {
  return `${norm(code)}|${norm(sub)}`;
}

/** Plus récente d'abord ; les factures sans date passent en dernier. */
function byRecency(a: FactRevenueLine, b: FactRevenueLine): number {
  const da = a.invoiceDate ?? "";
  const db = b.invoiceDate ?? "";
  if (da !== db) return da < db ? 1 : -1;
  if (a.invoiceId !== b.invoiceId) return a.invoiceId < b.invoiceId ? 1 : -1;
  return a.invoiceLineId < b.invoiceLineId ? 1 : a.invoiceLineId > b.invoiceLineId ? -1 : 0;
}

function latest<K extends keyof FactRevenueLine>(
  lines: FactRevenueLine[],
  field: K,
): FactRevenueLine[K] | null {
  for (const line of lines) {
    const value = line[field];
    if (value !== null && value !== undefined && value !== "") return value;
  }
  return null;
}

/** Nombre de mois couverts par une période de facture (fin incluse). */
export function periodMonths(start: IsoDate, end: IsoDate): number {
  const next = addDays(end, 1);
  const a = parts(start);
  const b = parts(next);
  if (a.day === b.day) return (b.year - a.year) * 12 + (b.month - a.month);
  return Math.round(diffDays(start, next) / 30.4375);
}

function monthsBetween(a: IsoDate, b: IsoDate): number {
  const pa = parts(a);
  const pb = parts(b);
  return (pb.year - pa.year) * 12 + (pb.month - pa.month);
}

const frDate = (value: IsoDate) => `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;

/**
 * Périodicité et ancrage déduits des factures d'une ligne (plus récente d'abord) :
 * 1. période de la facture la plus récente qui en porte une (fin + 1 jour − début) :
 *    1, 3, 6 ou 12 mois → Monthly, Quarterly, Semi-annual, Annual ; ancrage = début de période ;
 * 2. à défaut, écart entre les deux derniers mois de facturation distincts (1, 3, 6 ou 12) ;
 * 3. ancrage seul (sans périodicité) : début de période, sinon date de la dernière facture.
 */
export function inferBilling(
  lines: FactRevenueLine[],
): Pick<InvoiceProfile, "inferredMode" | "anchorDate" | "inference" | "inferenceDetail"> {
  let inferredMode: string | null = null;
  let anchorDate: IsoDate | null = null;
  let inference: string | null = null;
  let inferenceDetail: InferenceDetail | null = null;
  const withPeriod = lines.find(
    (line) => line.periodStartDate && line.periodEndDate && line.periodEndDate >= line.periodStartDate,
  );
  if (withPeriod?.periodStartDate && withPeriod.periodEndDate) {
    const months = periodMonths(withPeriod.periodStartDate, withPeriod.periodEndDate);
    if (MODE_FOR_MONTHS[months]) {
      inferredMode = MODE_FOR_MONTHS[months];
      anchorDate = withPeriod.periodStartDate;
      inference =
        `période facturée du ${frDate(withPeriod.periodStartDate)} au ${frDate(withPeriod.periodEndDate)} ` +
        `(${months} mois)`;
      inferenceDetail = {
        kind: "period",
        start: withPeriod.periodStartDate,
        end: withPeriod.periodEndDate,
        months,
      };
    }
  }
  if (!inferredMode) {
    const months = [
      ...new Set(
        lines
          .map((line) => line.invoiceDate)
          .filter((d): d is IsoDate => !!d)
          .map(monthOf),
      ),
    ]
      .sort()
      .reverse();
    if (months.length >= 2) {
      const gap = monthsBetween(`${months[1]}-01`, `${months[0]}-01`);
      if (MODE_FOR_MONTHS[gap]) {
        inferredMode = MODE_FOR_MONTHS[gap];
        const last = lines.find((line) => line.invoiceDate && monthOf(line.invoiceDate) === months[0]);
        anchorDate = last?.periodStartDate ?? last?.invoiceDate ?? null;
        inference = `factures de ${months[1].slice(5)}/${months[1].slice(0, 4)} et ${months[0].slice(5)}/${months[0].slice(0, 4)} (${gap} mois d'écart)`;
        inferenceDetail = { kind: "gap", from: months[1], to: months[0], gap };
      }
    }
  }
  if (!anchorDate) {
    const first = lines.find((line) => line.periodStartDate || line.invoiceDate);
    anchorDate = first?.periodStartDate ?? first?.invoiceDate ?? null;
    if (anchorDate && !inference) {
      inference = `dernière facture du ${frDate(anchorDate)}`;
      inferenceDetail = { kind: "last", date: anchorDate };
    }
  }
  return { inferredMode, anchorDate, inference, inferenceDetail };
}

function profile(lines: FactRevenueLine[], withInference: boolean): InvoiceProfile {
  const sorted = [...lines].sort(byRecency);
  const vat = latest(sorted, "vatRate");
  const subCategories = [...new Set(sorted.map((l) => l.revenueSubCategory).filter((s): s is string => !!s))];
  const inferred = withInference
    ? inferBilling(sorted)
    : { inferredMode: null, anchorDate: null, inference: null, inferenceDetail: null };
  return {
    invoiceCount: new Set(sorted.map((l) => l.invoiceId)).size,
    latestInvoiceDate: sorted[0]?.invoiceDate ?? null,
    latestInvoiceId: sorted[0]?.invoiceId ?? null,
    endCustomer: latest(sorted, "endCustomer"),
    billableCustomer: latest(sorted, "billableCustomer"),
    vatRate: vat === null ? null : (toDecimal(vat)?.toString() ?? null),
    revenueCategory: latest(sorted, "revenueCategory"),
    revenueSubCategory: latest(sorted, "revenueSubCategory"),
    subCategories,
    shortCode: latest(sorted, "shortCode"),
    longCode: latest(sorted, "longCode"),
    project: latest(sorted, "project"),
    dealStatus: latest(sorted, "dealStatus"),
    salesStatus: latest(sorted, "salesStatus"),
    paymentTerms: latest(sorted, "paymentTerms"),
    ...inferred,
  };
}

function groupBy(lines: FactRevenueLine[], keyOf: (line: FactRevenueLine) => string | null) {
  const groups = new Map<string, FactRevenueLine[]>();
  for (const line of lines) {
    const key = keyOf(line);
    if (key === null) continue;
    const list = groups.get(key);
    if (list) list.push(line);
    else groups.set(key, [line]);
  }
  return groups;
}

/**
 * Délais moyens de paiement par client, même règle que l'ancienne requête DAX
 * `powerbi_payments.QUERY` : lignes avec date de facture et date de paiement, paiement
 * passé (≤ aujourd'hui) et strictement postérieur à la facture ; pondération par ligne ;
 * moyenne arrondie au jour, demi loin de zéro. Moyenne globale en repli.
 */
export function computePaymentDelays(lines: FactRevenueLine[], today: IsoDate = todayParis()): PaymentDelays {
  const totals = new Map<string, { count: number; total: number }>();
  let count = 0;
  let total = 0;
  for (const line of lines) {
    const { invoiceDate, datePaid } = line;
    if (!invoiceDate || !datePaid || datePaid > today || datePaid <= invoiceDate) continue;
    const days = diffDays(invoiceDate, datePaid);
    const key = norm(line.endCustomer);
    const entry = totals.get(key) ?? { count: 0, total: 0 };
    entry.count += 1;
    entry.total += days;
    totals.set(key, entry);
    count += 1;
    total += days;
  }
  const mean = (sum: number, n: number) => new D(sum).div(n).toDecimalPlaces(0, D.ROUND_HALF_UP).toNumber();
  const lookup: Record<string, number> = {};
  for (const [key, entry] of totals) if (key) lookup[key] = mean(entry.total, entry.count);
  return {
    lookup,
    globalDays: count ? mean(total, count) : null,
    observations: count,
    customers: Object.keys(lookup).length,
  };
}

const isServices = (category: string | null) => norm(category).includes("service");

export type ReferenceOptions = {
  /**
   * Écarte les écritures d'abonnement comptable (TransType « Accrual ») : ce ne sont pas des factures
   * et elles portent parfois des dates postérieures à la clôture (TVA, client facturé erronés).
   * Défaut : vrai. Les délais de paiement ne sont pas concernés (une écriture sans paiement n'y compte pas).
   */
  excludeAccruals?: boolean;
  /** Ne retient que les factures datées au plus tard ce jour (ISO) ; défaut : aucune limite. */
  cutoff?: IsoDate | null;
  /**
   * Paiements pris en compte pour les délais : « pennylane » (défaut) écarte les lignes Legacy (ancien
   * système : comportement de paiement ancien, délais plus longs) ; « all » garde tout.
   */
  delaySources?: "pennylane" | "all";
};

const isAccrual = (line: FactRevenueLine) => norm(line.transType).includes("accrual");

/** Construit la référence compacte depuis l'instantané Fact_Revenue (lignes réelles : Source = Pennylane ou Legacy). */
export function buildInvoiceReference(
  allLines: FactRevenueLine[],
  snapshot: FactRevenueSnapshotInfo | null = null,
  today: IsoDate = todayParis(),
  options: ReferenceOptions = {},
): InvoiceReference {
  const excludeAccruals = options.excludeAccruals ?? true;
  const cutoff = options.cutoff ?? null;
  const lines = allLines.filter(
    (line) =>
      !(excludeAccruals && isAccrual(line)) && !(cutoff && line.invoiceDate && line.invoiceDate > cutoff),
  );
  const byCodeSub: Record<string, InvoiceProfile> = {};
  const byCode: Record<string, InvoiceProfile> = {};
  const byCustomerSub: Record<string, InvoiceProfile> = {};
  const byCustomerServices: Record<string, InvoiceProfile> = {};
  const customerHints: Record<string, CustomerHint> = {};
  for (const [key, group] of groupBy(lines, (l) =>
    norm(l.longCode) ? codeSubKey(l.longCode, l.revenueSubCategory) : null,
  )) {
    byCodeSub[key] = profile(group, true);
  }
  for (const [key, group] of groupBy(lines, (l) => norm(l.longCode) || null))
    byCode[key] = profile(group, false);
  for (const [key, group] of groupBy(lines, (l) =>
    norm(l.endCustomer) ? codeSubKey(l.endCustomer, l.revenueSubCategory) : null,
  )) {
    byCustomerSub[key] = profile(group, false);
  }
  for (const [key, group] of groupBy(lines, (l) =>
    norm(l.endCustomer) && isServices(l.revenueCategory) ? norm(l.endCustomer) : null,
  )) {
    byCustomerServices[key] = profile(group, false);
  }
  for (const [key, group] of groupBy(lines, (l) => norm(l.endCustomer) || null)) {
    const p = profile(group, false);
    customerHints[key] = {
      endCustomer: p.endCustomer ?? key,
      billableCustomer: p.billableCustomer,
      vatRate: p.vatRate,
      paymentTerms: p.paymentTerms,
    };
  }
  return {
    snapshot,
    invoiceLines: allLines.length,
    byCodeSub,
    byCode,
    byCustomerSub,
    byCustomerServices,
    customerHints,
    delays: computePaymentDelays(
      (options.delaySources ?? "pennylane") === "all"
        ? allLines
        : allLines.filter((l) => norm(l.source) !== "legacy"),
      today,
    ),
  };
}
