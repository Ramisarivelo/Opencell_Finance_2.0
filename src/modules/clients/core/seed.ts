import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { type IsoDate, todayParis } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";
import { buildInvoiceReference, codeSubKey } from "@/modules/billing/engine/reference/invoice-reference";
import type { ManualValues } from "@/modules/billing/engine/reference/manual";
import { lineKeyOf } from "./keys";
import type { AliasSource, BillingFrequency, CustomerStatus, LineKind, LineStatus, VatRegime } from "./types";
import { parseVatRate } from "./vat";

/**
 * Propositions de fiches client pour l'amorçage de la base : construites depuis Fact_Revenue, les
 * lignes des versions MRR, les compléments de facturation historiques ou un classeur Excel.
 * Calcul pur ; le dépôt (`server/repository.ts`) les applique SANS jamais écraser une valeur déjà saisie.
 */

export type SeedLine = {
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
  status?: LineStatus;
  notes?: string | null;
};

export type SeedCustomer = {
  name: string;
  billableName: string | null;
  vatRate: string | null;
  paymentDelayDays: number | null;
  aliases: string[];
  lines: SeedLine[];
  status?: CustomerStatus;
  country?: string | null;
  shortCode?: string | null;
  groupName?: string | null;
  currency?: string | null;
  vatRegime?: VatRegime | null;
  pennylaneCustomerId?: string | null;
  notes?: string | null;
};

export type SeedBatch = { source: AliasSource; customers: SeedCustomer[] };

const isServices = (category: string | null | undefined) => norm(category).includes("service");
const FREQUENCY = new Set<string>(["Monthly", "Quarterly", "Semi-annual", "Annual"]);
const asFrequency = (value: string | null | undefined): BillingFrequency | null =>
  value && FREQUENCY.has(value) ? (value as BillingFrequency) : null;

const emptyLine = (kind: LineKind): SeedLine => ({
  kind,
  projectCode: "",
  projectName: null,
  product: "",
  frequency: null,
  vatRate: null,
  firstBillingDate: null,
  paymentDelayDays: null,
  revenueCategory: null,
  dealStatus: null,
});

class Collector {
  private readonly byKey = new Map<string, SeedCustomer>();

  customer(name: string): SeedCustomer {
    const key = norm(name);
    let entry = this.byKey.get(key);
    if (!entry) {
      entry = {
        name: name.trim(),
        billableName: null,
        vatRate: null,
        paymentDelayDays: null,
        aliases: [],
        lines: [],
      };
      this.byKey.set(key, entry);
    }
    return entry;
  }

  all(): SeedCustomer[] {
    return [...this.byKey.values()].sort((a, b) => a.name.localeCompare(b.name, "fr"));
  }
}

/**
 * Depuis les factures réelles : un client par End customer, une ligne par code projet + produit.
 * La date de première facturation est la plus ancienne date de période (à défaut de facture) observée.
 */
export function seedFromFacts(lines: FactRevenueLine[], today: IsoDate = todayParis()): SeedBatch {
  const reference = buildInvoiceReference(lines, null, today);
  const earliest = new Map<string, IsoDate>();
  for (const line of lines) {
    if (norm(line.transType).includes("accrual") || !norm(line.longCode)) continue;
    const date = line.periodStartDate ?? line.invoiceDate;
    if (!date) continue;
    const key = codeSubKey(line.longCode, line.revenueSubCategory);
    const current = earliest.get(key);
    if (!current || date < current) earliest.set(key, date);
  }
  const out = new Collector();
  for (const hint of Object.values(reference.customerHints)) {
    const customer = out.customer(hint.endCustomer);
    customer.vatRate = parseVatRate(hint.vatRate);
    if (hint.billableCustomer && norm(hint.billableCustomer) !== norm(hint.endCustomer))
      customer.billableName = hint.billableCustomer;
    const days = reference.delays.lookup[norm(hint.endCustomer)];
    customer.paymentDelayDays = days !== undefined ? Math.round(days) : null;
  }
  for (const [key, p] of Object.entries(reference.byCodeSub)) {
    if (!p.endCustomer || !p.longCode) continue;
    const customer = out.customer(p.endCustomer);
    customer.lines.push({
      ...emptyLine(isServices(p.revenueCategory) ? "ps" : "mrr"),
      projectCode: p.longCode,
      projectName: p.project,
      product: p.revenueSubCategory ?? "",
      frequency: asFrequency(p.inferredMode),
      vatRate: parseVatRate(p.vatRate),
      firstBillingDate: earliest.get(key) ?? null,
      revenueCategory: p.revenueCategory,
      dealStatus: p.dealStatus,
    });
  }
  return { source: "fact_revenue", customers: out.all() };
}

/** Ligne d'une version MRR (licences) ou ligne de services, telle que stockée. */
export type MrrSeedLine = {
  client: string;
  projectCode: string | null;
  projectName: string | null;
  product: string | null;
  frequency: string | null;
  vatPercent: string | null;
  startDate: string | null;
  kind: LineKind;
};

/** Depuis les lignes des versions MRR : clients et lignes de saisie manuelle ou importée. */
export function seedFromMrr(rows: MrrSeedLine[]): SeedBatch {
  const out = new Collector();
  for (const row of rows) {
    if (!norm(row.client)) continue;
    const customer = out.customer(row.client);
    customer.lines.push({
      ...emptyLine(row.kind),
      projectCode: row.projectCode?.trim() ?? "",
      projectName: row.projectName,
      product: row.product?.trim() ?? "",
      frequency: row.kind === "mrr" ? asFrequency(row.frequency) : null,
      vatRate: parseVatRate(row.vatPercent),
      firstBillingDate: row.kind === "mrr" ? (row.startDate as IsoDate | null) : null,
    });
  }
  return { source: "mrr", customers: out.all() };
}

export type CompletionSeedRow = { customer: string; projectCode: string | null; values: ManualValues };

/** Depuis les compléments de facturation saisis jusqu'ici (`billing_completion`). */
export function seedFromCompletions(rows: CompletionSeedRow[]): SeedBatch {
  const out = new Collector();
  for (const row of rows) {
    if (!norm(row.customer)) continue;
    const customer = out.customer(row.customer);
    const v = row.values;
    if (v.billableCustomer && norm(v.billableCustomer) !== norm(row.customer))
      customer.billableName = v.billableCustomer;
    customer.vatRate = customer.vatRate ?? parseVatRate(v.vatRate);
    customer.paymentDelayDays = customer.paymentDelayDays ?? v.paymentDelayDays ?? null;
    if (norm(row.projectCode) === "" && !v.billingMode && !v.anchorDate) continue;
    customer.lines.push({
      ...emptyLine(isServices(v.revenueCategory) ? "ps" : "mrr"),
      projectCode: row.projectCode?.trim() ?? "",
      product: v.revenueSubCategory ?? "",
      frequency: asFrequency(v.billingMode),
      vatRate: parseVatRate(v.vatRate),
      firstBillingDate: v.anchorDate ?? null,
      paymentDelayDays: v.paymentDelayDays ?? null,
      revenueCategory: v.revenueCategory ?? null,
      dealStatus: v.dealStatus ?? null,
    });
  }
  return { source: "billing", customers: out.all() };
}

/** Clé de fusion de deux lignes d'amorçage d'un même client (code projet + produit). */
export const seedLineKey = (line: Pick<SeedLine, "projectCode" | "product">) =>
  lineKeyOf(line.projectCode, line.product);
