import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { addMonths, type IsoMonth } from "@/lib/core/dates";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { defaultHorizon, deriveActuals } from "./actuals";
import { contentFromFacts, deriveForecast } from "./forecast-facts";
import { DEFAULT_SCENARIOS, type MrrContent } from "./model";

function real(o: { code: string; month: string; mrr: string; transType?: string; source?: string }) {
  return {
    invoiceId: `F-${o.code}`,
    invoiceLineId: "1",
    endCustomer: o.code,
    billableCustomer: null,
    shortCode: null,
    longCode: o.code,
    project: null,
    revenueCategory: "Licensing",
    revenueSubCategory: "License",
    vatRate: null,
    invoiceDate: "2026-01-10",
    accrualDate: null,
    periodStartDate: null,
    periodEndDate: null,
    dueDate: null,
    datePaid: null,
    paymentTerms: null,
    paymentStatus: null,
    baseAmountExVat: "1.00",
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: "Board - Forecast",
    source: o.source ?? "Pennylane",
    period: `${o.month}-01`,
    transType: o.transType ?? "Invoice",
    periodMonth: o.month,
    mrr: o.mrr,
  } as FactRevenueLine;
}

function forecast(code: string, month: string, mrr: string): FactForecastLine {
  return {
    source: "Forecast",
    transType: "Forecast",
    scenario: "Board - Forecast",
    period: `${month}-01`,
    periodMonth: month,
    endCustomer: code,
    billableCustomer: null,
    shortCode: null,
    longCode: code,
    project: null,
    revenueCategory: "Licensing",
    revenueSubCategory: "License",
    dealStatus: null,
    salesStatus: null,
    mrr,
    baseAmountExVat: null,
    invoiceDate: null,
    periodStartDate: null,
    periodEndDate: null,
  };
}

function monthTotal(content: MrrContent, month: IsoMonth): number {
  return content.lines.reduce((sum, l) => sum + Number(l.values[month] ?? 0), 0);
}

describe("MRR d'un mois futur = réel déjà présent + prévision générée (comme Power BI)", () => {
  const closing = "2026-09";
  const horizon = defaultHorizon(closing);
  const facts = [
    real({ code: "A", month: "2026-08", mrr: "100" }),
    real({ code: "A", month: "2026-09", mrr: "100" }),
    // Facture annuelle : Period futur déjà présent côté réel.
    real({ code: "A", month: "2026-10", mrr: "100" }),
    // Accrual Pennylane sur un mois futur.
    real({ code: "B", month: "2026-10", mrr: "20", transType: "Accrual" }),
  ];
  const forecastRows = [
    forecast("C", "2026-10", "50"),
    forecast("A", "2026-11", "100"),
    forecast("C", "2026-11", "150"),
  ];

  const build = (withRealFuture: boolean) => {
    const actuals = deriveActuals(facts, { closingMonth: closing, fromMonth: horizon.start });
    const realFuture = deriveActuals(facts, {
      closingMonth: horizon.end,
      fromMonth: addMonths(closing, 1),
    });
    const derivation = deriveForecast(forecastRows, { closingMonth: closing, horizon });
    return contentFromFacts(
      actuals,
      derivation,
      DEFAULT_SCENARIOS,
      horizon,
      withRealFuture ? realFuture : null,
    ).content;
  };

  it("additionne les lignes réelles futures et les lignes de prévision", () => {
    const content = build(true);
    expect(monthTotal(content, "2026-09")).toBe(100);
    expect(monthTotal(content, "2026-10")).toBe(170); // A 100 (facturé) + B 20 (accrual) + C 50 (prévision)
    expect(monthTotal(content, "2026-11")).toBe(250); // A 100 + C 150 (rien de réel pour B)
  });

  it("sans MRR réel futur, le mois est faux (régression constatée : 197 129 au lieu de 448 581)", () => {
    expect(monthTotal(build(false), "2026-10")).toBe(50);
  });
});
