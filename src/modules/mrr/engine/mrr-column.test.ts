import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { monthRange } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { alignActuals, contentFromActuals, defaultHorizon, deriveActuals } from "./actuals";
import { buildCodeSeries } from "./codes";
import { contentFromFacts, deriveForecast } from "./forecast-facts";
import { DEFAULT_SCENARIOS, type MrrContent } from "./model";
import { toMrrLines } from "./reconcile";
import { maxTotalMrr, sanityWarnings } from "./sanity";

/** Ligne réelle Fact_Revenue : une par facture × ligne × Period, MRR mensuel dans la colonne MRR. */
function real(overrides: Partial<FactRevenueLine> & { month: string; mrr: string }): FactRevenueLine {
  const { month, mrr, ...rest } = overrides;
  return {
    invoiceId: "F1",
    invoiceLineId: "1",
    endCustomer: "Acme",
    billableCustomer: null,
    shortCode: null,
    longCode: "P-1",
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
    baseAmountExVat: "99999.00",
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: "Base case",
    source: "Pennylane",
    period: `${month}-01`,
    transType: "Invoice",
    periodMonth: month,
    mrr,
    ...rest,
  };
}

function fc(overrides: Partial<FactForecastLine> & { month: string; mrr: string | null }): FactForecastLine {
  const { month, mrr, ...rest } = overrides;
  return {
    source: "Forecast",
    transType: "Forecast",
    scenario: "Base case",
    period: `${month}-01`,
    periodMonth: month,
    endCustomer: "Acme",
    billableCustomer: null,
    shortCode: null,
    longCode: "P-1",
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
    ...rest,
  };
}

const lineOf = (content: MrrContent, code: string, scenario = "BC") =>
  content.lines.find((l) => l.projectCode === code && l.scenarioKey === scenario);

function movements(content: MrrContent, scenario: string, code: string) {
  const months = monthRange(content.horizon.start, content.horizon.end);
  const lines = toMrrLines(content).filter((l) => l.scenarioId === scenario);
  const series = buildCodeSeries(lines, months).find((s) => s.code === code);
  return months
    .map((month, i) => ({
      month,
      type: series?.types[i],
      delta: series?.delta[i].toFixed(2),
      mrr: series?.mrr[i].toFixed(2),
    }))
    .filter((m) => m.type && m.type !== "Carry-over" && m.type !== "No MRR");
}

describe("MRR réel = colonne MRR par Period (aucune répartition)", () => {
  it("ligne annuelle répétée sur 12 Period : MRR = montant / 12, jamais le montant HT", () => {
    const months = monthRange("2026-01", "2026-12");
    const rows = months.map((month) =>
      real({
        month,
        mrr: "1000.00",
        baseAmountExVat: "12000.00",
        periodStartDate: "2026-01-01",
        periodEndDate: "2026-12-31",
      }),
    );
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.licensing).toHaveLength(1);
    const values = actuals.licensing[0].values;
    expect([...values.keys()]).toEqual(monthRange("2026-01", "2026-09"));
    expect([...values.values()].every((v) => v.toFixed(2) === "1000.00")).toBe(true);
    expect(actuals.licensing[0].frequency).toBe("Annual");
    expect(actuals.report.rowsAfterClosing).toBe(3);
    expect(actuals.report.mrrRows).toBe(9);
  });

  it("facture datée en N dont les Period tombent en N+1 : mois de N+1 réels dès que la clôture les couvre", () => {
    const rows = ["2026-12", "2027-01", "2027-02", "2027-03"].map((month) =>
      real({ month, mrr: "500.00", invoiceDate: "2026-11-20" }),
    );
    const actuals = deriveActuals(rows, { closingMonth: "2027-02", fromMonth: "2026-12" });
    expect([...actuals.licensing[0].values.keys()]).toEqual(["2026-12", "2027-01", "2027-02"]);
  });

  it("les Period postérieures à la clôture ne sont jamais des mois réels", () => {
    const rows = [real({ month: "2026-09", mrr: "10.00" }), real({ month: "2026-10", mrr: "99.00" })];
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect([...actuals.licensing[0].values.entries()].map(([m, v]) => [m, v.toFixed(2)])).toEqual([
      ["2026-09", "10.00"],
    ]);
    expect(actuals.report.rowsAfterClosing).toBe(1);
  });

  it("somme les lignes d'un même code × produit × mois (plusieurs factures)", () => {
    const rows = [
      real({ month: "2026-05", mrr: "100.00", invoiceId: "A" }),
      real({ month: "2026-05", mrr: "40.50", invoiceId: "B" }),
    ];
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.licensing[0].values.get("2026-05")?.toFixed(2)).toBe("140.50");
  });

  it("sans valeur MRR dans l'instantané : aucune dérivation depuis les montants, signalé", () => {
    const rows = [real({ month: "2026-05", mrr: "1" })].map((r) => ({ ...r, mrr: null }));
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.licensing).toHaveLength(0);
    expect(actuals.report.noMrrData).toBe(true);
    expect(actuals.report.rowsWithoutMrr).toBe(1);
  });

  it("arrêt d'un code en juillet (type OVH) : Churn en juillet, pas en août", () => {
    // Facture annuelle couvrant jusqu'en août, mais MRR de Power BI arrêté après juin.
    const rows = monthRange("2026-01", "2026-06").map((month) =>
      real({
        month,
        mrr: "28500.00",
        longCode: "OVH-X",
        periodEndDate: "2026-08-31",
        baseAmountExVat: "342000.00",
      }),
    );
    rows.push(
      ...monthRange("2026-01", "2026-09").map((month) => real({ month, mrr: "1000.00", longCode: "AUTRE" })),
    );
    const horizon = defaultHorizon("2026-09");
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: horizon.start });
    const content = contentFromActuals(actuals, DEFAULT_SCENARIOS, horizon);
    const churn = movements(content, "BC", "OVH-X").filter((m) => m.type === "Churn");
    expect(churn).toEqual([{ month: "2026-07", type: "Churn", delta: "-28500.00", mrr: "0.00" }]);
  });
});

describe("prévision : colonne MRR par Period et par scénario", () => {
  const horizon = { start: "2025-12", end: "2027-03" };
  const closing = "2026-09";
  const baseActuals = () =>
    deriveActuals(
      [
        ...monthRange("2026-01", "2026-09").map((month) => real({ month, mrr: "1000.00" })),
        ...monthRange("2026-01", "2026-09").map((month) => real({ month, mrr: "300.00", longCode: "P-2" })),
      ],
      { closingMonth: closing, fromMonth: horizon.start },
    );

  it("un code qui s'arrête dans la prévision churne au mois exact (pas de prolongement à plat)", () => {
    const rows: FactForecastLine[] = [];
    for (const month of monthRange("2026-10", "2027-03")) {
      rows.push(fc({ month, mrr: "300.00", longCode: "P-2" }));
      if (month <= "2026-12") rows.push(fc({ month, mrr: "1000.00" }));
    }
    const derivation = deriveForecast(rows, { closingMonth: closing, horizon });
    const { content, usedForecast } = contentFromFacts(baseActuals(), derivation, DEFAULT_SCENARIOS, horizon);
    expect(usedForecast).toBe(true);
    expect(movements(content, "BC", "P-1").filter((m) => m.type === "Churn")).toEqual([
      { month: "2027-01", type: "Churn", delta: "-1000.00", mrr: "0.00" },
    ]);
    expect(lineOf(content, "P-2")?.values["2027-03"]).toBe("300.00");
  });

  it("plusieurs sources sur la même cellule : recouvrement signalé, filtre de sources sans double compte", () => {
    const rows = [
      fc({ month: "2026-10", mrr: "1000.00" }),
      fc({ month: "2026-10", mrr: "1000.00", source: "Budget", transType: "Budget" }),
      fc({ month: "2026-10", mrr: "300.00", longCode: "P-2" }),
    ];
    const both = deriveForecast(rows, { closingMonth: closing, horizon });
    expect(both.report.overlapCells).toBe(1);
    expect(both.report.origins.map((o) => o.source).sort()).toEqual(["Budget", "Forecast"]);
    expect(
      both.scenarios[0].licensing
        .find((i) => i.projectCode === "P-1")
        ?.values.get("2026-10")
        ?.toFixed(2),
    ).toBe("2000.00");
    const only = deriveForecast(rows, { closingMonth: closing, horizon, sources: ["forecast"] });
    expect(only.report.overlapCells).toBe(0);
    expect(only.report.excludedBySource).toBe(1);
    expect(
      only.scenarios[0].licensing
        .find((i) => i.projectCode === "P-1")
        ?.values.get("2026-10")
        ?.toFixed(2),
    ).toBe("1000.00");
  });

  it("mois sans aucune ligne de prévision : prolongé à plat et listé", () => {
    const rows = [
      fc({ month: "2026-10", mrr: "1000.00" }),
      fc({ month: "2026-10", mrr: "300.00", longCode: "P-2" }),
    ];
    const derivation = deriveForecast(rows, { closingMonth: closing, horizon });
    expect(derivation.report.scenarios[0].flatMonths).toContain("2026-11");
    const { content } = contentFromFacts(baseActuals(), derivation, DEFAULT_SCENARIOS, horizon);
    expect(lineOf(content, "P-1")?.values["2026-11"]).toBe("1000.00");
    expect(lineOf(content, "P-1")?.values["2027-03"]).toBe("1000.00");
  });

  it("n'étale jamais un montant : Licensing sans MRR ignoré, lignes ≤ clôture ignorées", () => {
    const rows = [
      fc({
        month: "2026-10",
        mrr: null,
        baseAmountExVat: "12000.00",
        periodStartDate: "2026-10-01",
        periodEndDate: "2027-09-30",
      }),
      fc({ month: "2026-08", mrr: "500.00", longCode: "P-9" }),
    ];
    const derivation = deriveForecast(rows, { closingMonth: closing, horizon });
    expect(derivation.scenarios).toHaveLength(0);
    expect(derivation.report.ignoredWithoutAmount).toBe(1);
    expect(derivation.report.outOfRange).toBe(1);
  });
});

describe("alignement d'un classeur sur Fact_Revenue", () => {
  const horizon = { start: "2025-12", end: "2026-12" };
  const file: MrrContent = {
    horizon,
    scenarios: [{ key: "BC", code: "BC", label: "Board" }],
    lines: [
      {
        scenarioKey: "BC",
        client: "ACME ",
        projectCode: " su-acme-01 ",
        product: "LICENSE enterprise",
        frequency: "Monthly",
        vatPercent: null,
        origin: "import",
        values: { "2026-07": "900.00", "2026-08": "900.00", "2026-09": "900.00", "2026-10": "900.00" },
      },
      {
        scenarioKey: "BC",
        client: "Fantôme",
        projectCode: "SU-GHOST",
        product: "Licence",
        frequency: "Monthly",
        vatPercent: null,
        origin: "import",
        values: { "2026-08": "62000.00", "2026-09": "62000.00" },
      },
    ],
    ps: [],
  };

  it("rapproche code, client et produit sans tenir compte casse, espaces ni accents", () => {
    const rows = monthRange("2026-07", "2026-09").map((month) =>
      real({
        month,
        mrr: "1000.00",
        longCode: "SU-ACME-01",
        endCustomer: "Acmé",
        revenueSubCategory: "License Enterprise",
      }),
    );
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: horizon.start });
    const { content, report } = alignActuals(file, actuals);
    expect(report.matchedLines).toBe(1);
    expect(lineOf(content, " su-acme-01 ")?.values["2026-09"]).toBe("1000.00");
    // Prévision du classeur conservée.
    expect(lineOf(content, " su-acme-01 ")?.values["2026-10"]).toBe("900.00");
  });

  it("liste les lignes du classeur absentes de Fact_Revenue avec leurs montants, et les écarts de clôture", () => {
    const rows = monthRange("2026-07", "2026-09").map((month) =>
      real({
        month,
        mrr: "1000.00",
        longCode: "SU-ACME-01",
        endCustomer: "Acmé",
        revenueSubCategory: "License Enterprise",
      }),
    );
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: horizon.start });
    const { content, report } = alignActuals(file, actuals);
    // Mise à zéro des mois réels de la ligne sans correspondance, mais signalée avec son montant.
    expect(lineOf(content, "SU-GHOST")?.values["2026-09"]).toBeUndefined();
    expect(report.unmatchedLines).toBe(1);
    expect(report.unmatched?.[0]).toMatchObject({
      projectCode: "SU-GHOST",
      fileClosing: "62000.00",
      fileActualSum: "124000.00",
    });
    expect(report.unmatchedClosingAmount).toBe("62000.00");
    // Écart de clôture par code : le fantôme (classeur 62 000, Fact_Revenue 0) et le code aligné (900 → 1 000).
    const ghost = report.boundary?.find((b) => b.projectCode === "SU-GHOST");
    expect(ghost).toMatchObject({ fileClosing: "62000.00", actualClosing: "0.00", diff: "62000.00" });
    expect(report.boundary?.[0].projectCode).toBe("SU-GHOST");
    expect(report.monthTotals?.find((m) => m.month === "2026-09")).toMatchObject({
      file: "62900.00",
      actual: "1000.00",
    });
  });

  it("MRR d'un code absent du classeur : ajouté et prolongé à plat", () => {
    const rows = [real({ month: "2026-09", mrr: "70.00", longCode: "NOUVEAU" })];
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: horizon.start });
    const { content, report } = alignActuals(file, actuals);
    expect(report.addedLines).toBe(1);
    expect(lineOf(content, "NOUVEAU")?.values["2026-12"]).toBe("70.00");
  });
});

describe("contrôles de vraisemblance", () => {
  const horizon = { start: "2026-01", end: "2026-06" };
  const content = (values: Record<string, string>, extra: Record<string, string> = {}): MrrContent => ({
    horizon,
    scenarios: [{ key: "BC", code: "BC", label: "Board" }],
    lines: [
      {
        scenarioKey: "BC",
        client: "A",
        projectCode: "P-1",
        product: "L",
        frequency: "Monthly",
        vatPercent: null,
        origin: "import",
        values,
      },
      {
        scenarioKey: "BC",
        client: "B",
        projectCode: "P-2",
        product: "L",
        frequency: "Monthly",
        vatPercent: null,
        origin: "import",
        values: extra,
      },
    ],
    ps: [],
  });

  it("signale une variation du total au-delà de ±20 % et un Upsell supérieur à 3 fois le MRR précédent", () => {
    const base = Object.fromEntries(monthRange("2026-01", "2026-06").map((m) => [m, "100.00"]));
    const warnings = sanityWarnings(
      content({ ...base, "2026-04": "500.00", "2026-05": "500.00", "2026-06": "500.00" }),
    );
    expect(warnings.some((w) => w.code === "total_jump" && w.month === "2026-04")).toBe(true);
    expect(warnings.some((w) => w.code === "code_jump" && w.projectCode === "P-1")).toBe(true);
  });

  it("signale un MRR total supérieur à 3 fois le maximum de référence", () => {
    const base = Object.fromEntries(monthRange("2026-01", "2026-06").map((m) => [m, "1000.00"]));
    const warnings = sanityWarnings(content(base), { referenceMax: new D(100), referenceLabel: "classeur" });
    expect(warnings.find((w) => w.code === "total_vs_reference")?.level).toBe("critical");
  });

  it("ne dit rien d'un MRR stable", () => {
    const base = Object.fromEntries(monthRange("2026-01", "2026-06").map((m) => [m, "100.00"]));
    const stable = content(base);
    expect(sanityWarnings(stable, { referenceMax: maxTotalMrr(stable) })).toEqual([]);
  });
});
