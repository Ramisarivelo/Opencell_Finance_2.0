import type { BillingSource, MrrSourceRecord, SourceBlock } from "@/lib/contracts/billing-source";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { type IsoDate, type IsoMonth, monthRange } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { buildInvoiceReference, type InvoiceReference } from "../reference/invoice-reference";
import { MOVEMENTS, type Movement, type MrrLine, type ScenarioData } from "./model";

/** Données synthétiques des tests du moteur (aucune donnée réelle). */

export const MONTHS: IsoMonth[] = monthRange("2025-12", "2027-12");
export const CLOSING: IsoMonth = "2026-08";

export type LineSpec = {
  customer?: string;
  sub?: string;
  mode?: string | null;
  /** MRR de clôture par mois (les mois absents valent 0). */
  closing: Record<IsoMonth, number | string>;
  /** Mouvements « Type|AAAA-MM » → montant. */
  movements?: Record<string, number | string>;
  renewal?: IsoDate | null;
  billingStart?: IsoDate | null;
  startDate?: IsoDate | null;
  code?: string;
  row?: number;
  fmt?: "v6" | "v2" | "mrr_module";
  deal?: string | null;
};

/** Valeur plate de `start` à `end` (inclus). */
export function flat(
  amount: number | string,
  start: IsoMonth = MONTHS[0],
  end: IsoMonth = MONTHS[MONTHS.length - 1],
) {
  return Object.fromEntries(MONTHS.filter((m) => m >= start && m <= end).map((m) => [m, amount]));
}

export function mrrLine(spec: LineSpec): MrrLine {
  const row = spec.row ?? 10;
  const closing = new Map<IsoMonth, Dec>(MONTHS.map((m) => [m, new D(spec.closing[m] ?? 0)]));
  const movements = Object.fromEntries(
    MOVEMENTS.map((type) => [type, new Map<IsoMonth, Dec>(MONTHS.map((m) => [m, ZERO]))]),
  ) as Record<Movement, Map<IsoMonth, Dec>>;
  for (const [key, value] of Object.entries(spec.movements ?? {})) {
    const [type, month] = key.split("|") as [Movement, IsoMonth];
    movements[type].set(month, new D(value));
  }
  const opening = new Map<IsoMonth, Dec>();
  let previous = ZERO;
  MONTHS.forEach((m, index) => {
    const moved = MOVEMENTS.reduce((sum, type) => sum.plus(movements[type].get(m) ?? ZERO), ZERO);
    opening.set(m, index === 0 ? (closing.get(m) ?? ZERO).minus(moved) : previous);
    previous = closing.get(m) ?? ZERO;
  });
  const cells = new Map(
    MONTHS.map((m) => [
      m,
      { Closing: { sourceId: `id-${row}-${m.replace("-", "")}`, cell: `X${row}`, row } },
    ]),
  );
  return {
    scenario: "BC",
    sheet: "2608_BaseCase",
    row,
    customer: spec.customer ?? "Client",
    dealStatus: spec.deal === undefined ? "Backlog" : spec.deal,
    projectCode: spec.code ?? "SUCLI-FR-XXX",
    projectName: "Projet",
    subCategory: spec.sub ?? "Advanced Support",
    billingMode: spec.mode === undefined ? "Monthly" : spec.mode,
    renewalDate: spec.renewal ?? null,
    billingStartDate: spec.billingStart ?? null,
    startDate: spec.startDate ?? null,
    closing,
    opening,
    movements,
    cells,
    lineNumber: row,
    lineKey: null,
    fmt: spec.fmt ?? "v2",
    vatByMonth: new Map(),
  };
}

export function scenarioOf(lines: MrrLine[], fmt: "v6" | "v2" | "mrr_module" = "v2"): ScenarioData {
  return { code: "BC", sheet: "2608_BaseCase", months: MONTHS, lines, services: [], fmt };
}

/** Facture réelle synthétique. */
export function invoice(partial: Partial<FactRevenueLine>): FactRevenueLine {
  return {
    invoiceId: "F1",
    invoiceLineId: "1",
    endCustomer: "Client",
    billableCustomer: "Client SA",
    shortCode: "SUCLI",
    longCode: "SUCLI-FR-XXX",
    project: "Projet",
    revenueCategory: "License",
    revenueSubCategory: "Advanced Support",
    vatRate: "0.2",
    invoiceDate: "2025-01-01",
    accrualDate: null,
    periodStartDate: null,
    periodEndDate: null,
    dueDate: null,
    datePaid: "2025-02-15",
    paymentTerms: null,
    paymentStatus: "Paid",
    baseAmountExVat: "1000",
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: "Backlog",
    salesStatus: null,
    scenario: null,
    source: "Pennylane",
    period: null,
    transType: "Invoice",
    ...partial,
  };
}

export function referenceOf(lines: Partial<FactRevenueLine>[]): InvoiceReference {
  return buildInvoiceReference(lines.map(invoice), null, "2026-09-01");
}

type RecordSpec = {
  customer: string;
  code: string;
  sub?: string;
  mode?: string | null;
  category?: "Licensing" | "Professional Services";
  /** MRR de clôture par mois. */
  closing: Record<IsoMonth, number | string>;
  scenario?: string;
  startDate?: IsoDate | null;
  rowKey?: string;
};

/** Source de facturation synthétique (format v6) : une ligne = un bloc Closing + Opening nul. */
export function billingSource(specs: RecordSpec[], closing: IsoMonth | null = CLOSING): BillingSource {
  const records: MrrSourceRecord[] = [];
  const scenarios = new Set<string>();
  specs.forEach((spec, index) => {
    const scenario = spec.scenario ?? "BC";
    scenarios.add(scenario);
    const rowKey = spec.rowKey ?? `${scenario}#${index + 2}`;
    const blocks: SourceBlock[] =
      (spec.category ?? "Licensing") === "Licensing"
        ? ["Opening", "Churn", "Downsell", "Upsell", "New", "Closing"]
        : ["Professional Services"];
    for (const block of blocks) {
      for (const month of MONTHS) {
        const amount =
          block === "Closing" || block === "Professional Services" ? (spec.closing[month] ?? 0) : 0;
        records.push({
          scenario,
          endCustomer: spec.customer,
          projectCode: spec.code,
          projectName: "Projet",
          revenueSubcategory: spec.sub ?? "Advanced Support",
          revenueCategory: spec.category ?? "Licensing",
          dealStatus: "Backlog",
          billingMode: spec.mode === undefined ? "Monthly" : spec.mode,
          mrrVatPercent: null,
          annualRenewalDate: null,
          billingStartDate: null,
          startDate: spec.startDate ?? null,
          period: `${month}-01`,
          sourceBlock: block,
          amount: String(amount),
          sourceSheet: `${scenario}_sheet`,
          sourceRow: index + 2,
          sourceId: `id-${index}`,
          sourceCell: `X${index + 2}`,
          sourceColumn: "X",
          lineNumber: index + 1,
          rowKey,
        });
      }
    }
  });
  const codes = [...scenarios];
  return {
    records,
    errors: [],
    warnings: [],
    metadata: {
      format: "v6",
      valid: true,
      sourceName: "synthetique.xlsx",
      sourceSha256: "x",
      sourceVersionId: null,
      scenarios: codes,
      scenarioLabels: {},
      closingMonth: closing,
      closingSource: "test",
      lineCounts: {},
    },
    recap: { available: false, sheet: null, scenarios: {} },
  };
}
