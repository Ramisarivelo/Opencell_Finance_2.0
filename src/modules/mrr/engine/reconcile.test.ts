import { describe, expect, it } from "vitest";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { deriveForecast } from "./forecast-facts";
import type { ContentLine, MrrContent } from "./model";
import { type FileBlockAmount, reconcileMovements } from "./reconcile";

const horizon = { start: "2025-12", end: "2026-12" };
const months = [
  "2025-12",
  "2026-01",
  "2026-02",
  "2026-03",
  "2026-04",
  "2026-05",
  "2026-06",
  "2026-07",
  "2026-08",
  "2026-09",
  "2026-10",
  "2026-11",
  "2026-12",
];

function cl(code: string, product: string, steps: [string, number][]): ContentLine {
  const values: Record<string, string> = {};
  for (const month of months) {
    let v = 0;
    for (const [from, amount] of steps) if (month >= from) v = amount;
    if (v) values[month] = v.toFixed(2);
  }
  return {
    scenarioKey: "BC",
    client: "Client",
    projectCode: code,
    projectName: null,
    product,
    startDate: null,
    frequency: "Monthly",
    vatPercent: "20",
    origin: "import",
    values,
  };
}

const content: MrrContent = {
  horizon,
  scenarios: [{ key: "BC", code: "BC", label: "Board" }],
  lines: [
    cl("P-OLD", "Support", [
      ["2025-12", 50000],
      ["2026-11", 63000],
    ]),
    cl("P-OLD", "Nouveau module", [["2026-11", 11400]]),
    cl("P-NEW", "Licence", [
      ["2026-03", 100],
      ["2026-07", 160],
    ]),
  ],
  ps: [],
};

const block = (
  code: string,
  month: string,
  role: FileBlockAmount["role"],
  amount: number,
): FileBlockAmount => ({
  scenarioKey: "BC",
  projectCode: code,
  month,
  role,
  amount: amount.toFixed(2),
});

describe("rapprochement des blocs du classeur avec la règle DAX", () => {
  const blocks: FileBlockAmount[] = [
    // Le fichier compte le nouveau produit en New et la hausse en Upsell (niveau produit).
    block("P-OLD", "2026-11", "New", 11400),
    block("P-OLD", "2026-11", "Upsell", 13000),
    block("P-OLD", "2026-11", "Closing", 74400),
    block("P-NEW", "2026-11", "Closing", 160),
    // Code créé en 2026 : le fichier classe la hausse en Upsell, la règle DAX en New.
    block("P-NEW", "2026-07", "Upsell", 60),
    block("P-NEW", "2026-07", "Closing", 160),
  ];
  const report = reconcileMovements(content, blocks);

  it("le MRR de clôture correspond ; le total mensuel New + Upsell est identique", () => {
    const nov = report.months.find((m) => m.month === "2026-11");
    expect(nov?.closingOk).toBe(true);
    expect(nov?.dax.newMrr).toBe("0.00");
    expect(nov?.dax.upsell).toBe("24400.00");
    expect(nov?.file.newMrr).toBe("11400.00");
    expect(nov?.diff.newMrr).toBe("-11400.00");
    expect(nov?.diff.upsell).toBe("11400.00");
    expect(nov?.movementsOk).toBe(false);
  });

  it("explique chaque écart par une catégorie", () => {
    const nov = report.differences.find((d) => d.month === "2026-11");
    expect(nov?.category).toBe("new_product_on_active_code");
    expect(nov?.daxType).toBe("Upsell");
    const july = report.differences.find((d) => d.month === "2026-07");
    expect(july?.category).toBe("creation_year");
    expect(july?.daxType).toBe("New");
    expect(report.categories.map((c) => c.category).sort()).toEqual([
      "creation_year",
      "new_product_on_active_code",
    ]);
    expect(report.note).toContain("règle DAX");
  });
});

describe("prévisions du modèle (Fact_Revenue hors Pennylane / Legacy)", () => {
  const base: FactForecastLine = {
    source: "Forecast",
    transType: null,
    scenario: "Base case",
    period: null,
    periodMonth: null,
    endCustomer: "Acme",
    billableCustomer: null,
    shortCode: null,
    longCode: "P-1",
    project: null,
    revenueCategory: "Licensing",
    revenueSubCategory: "Sub",
    dealStatus: null,
    salesStatus: null,
    mrr: null,
    baseAmountExVat: null,
    invoiceDate: null,
    periodStartDate: null,
    periodEndDate: null,
  };
  const ctx = { closingMonth: "2026-03", horizon: { start: "2025-12", end: "2026-12" } };

  it("priorité A (MRR + Period), B (période de service), C (Period), D (ignoré)", () => {
    const result = deriveForecast(
      [
        { ...base, mrr: "100", periodMonth: "2026-05", baseAmountExVat: "9999" },
        {
          ...base,
          longCode: "P-2",
          baseAmountExVat: "1200",
          periodStartDate: "2026-04-01",
          periodEndDate: "2026-09-30",
        },
        { ...base, longCode: "P-3", baseAmountExVat: "70", periodMonth: "2026-06" },
        { ...base, longCode: "P-4" },
        { ...base, longCode: null },
        {
          ...base,
          longCode: "P-6",
          revenueCategory: "Hardware",
          revenueSubCategory: "Box",
          mrr: "5",
          periodMonth: "2026-05",
        },
        // Mois ≤ clôture ou hors horizon : non repris.
        { ...base, longCode: "P-7", mrr: "5", periodMonth: "2026-02" },
      ],
      ctx,
    );
    const report = result.report;
    expect(report.usedMrrColumn).toBe(2);
    expect(report.usedServicePeriod).toBe(1);
    expect(report.usedPeriodMonth).toBe(1);
    expect(report.ignoredWithoutAmount).toBe(1);
    expect(report.ignoredWithoutCode).toBe(1);
    expect(report.ignoredOther).toBe(1);
    const lines = result.scenarios[0].licensing;
    const byCode = (code: string) => lines.find((l) => l.projectCode === code);
    expect(byCode("P-1")?.values.get("2026-05")?.toFixed(2)).toBe("100.00");
    expect(byCode("P-2")?.values.get("2026-04")?.toFixed(2)).toBe("200.00");
    expect(byCode("P-2")?.values.get("2026-09")?.toFixed(2)).toBe("200.00");
    expect(byCode("P-3")?.values.get("2026-06")?.toFixed(2)).toBe("70.00");
    expect(byCode("P-7")).toBeUndefined();
  });

  it("scénarios : alias connus, inconnus en scénario libre avec le libellé d'origine", () => {
    const result = deriveForecast(
      [
        { ...base, mrr: "10", periodMonth: "2026-05" },
        { ...base, scenario: "Board case", longCode: "P-2", mrr: "10", periodMonth: "2026-05" },
        { ...base, scenario: "Hypothèse optimiste", mrr: "10", periodMonth: "2026-05" },
        { ...base, scenario: null, mrr: "10", periodMonth: "2026-05", longCode: "P-9" },
      ],
      ctx,
    );
    const codes = result.scenarios.map((s) => [s.scenario.code, s.scenario.label]);
    expect(codes.find(([c]) => c === "BC")).toBeTruthy();
    expect(result.scenarios.find((s) => s.scenario.code === "BC")?.licensing).toHaveLength(2);
    expect(result.scenarios.find((s) => s.scenario.label === "Hypothèse optimiste")?.scenario.code).toBe(
      "HYPOTHESE-OP",
    );
    expect(result.scenarios.some((s) => s.scenario.label === "Sans scénario")).toBe(true);
  });
});
