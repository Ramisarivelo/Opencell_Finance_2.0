import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { monthRange } from "@/lib/core/dates";
import { createTestDb } from "@/lib/db/testing";
import { storeFactForecastSnapshot } from "@/lib/integrations/powerbi/fact-forecast";
import { type FactForecastLine, toForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { storeFactRevenueSnapshot } from "@/lib/integrations/powerbi/fact-revenue";
import { createMrrFromFacts } from "../server/create";
import { alignActuals, defaultHorizon, deriveActuals } from "./actuals";
import { contentFromFacts, deriveForecast } from "./forecast-facts";
import { DEFAULT_SCENARIOS, type MrrContent } from "./model";
import { psYearWarnings } from "./sanity";

/** Ligne réelle PS : montant du contrat répété à chaque Period, Revenue MTD = revenu mensuel. */
function real(o: Partial<FactRevenueLine> & { month: string; revenueMtd: string | null }): FactRevenueLine {
  const { month, ...rest } = o;
  return {
    invoiceId: "F1",
    invoiceLineId: "1",
    endCustomer: "Acme",
    billableCustomer: null,
    shortCode: null,
    longCode: "PS-1",
    project: null,
    revenueCategory: "Services",
    revenueSubCategory: "Fixed Fee Integration Services",
    vatRate: null,
    invoiceDate: "2026-01-10",
    accrualDate: null,
    periodStartDate: null,
    periodEndDate: null,
    dueDate: null,
    datePaid: null,
    paymentTerms: null,
    paymentStatus: null,
    baseAmountExVat: "100000.00",
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: "Board - Forecast",
    source: "Pennylane",
    period: `${month}-01`,
    transType: "Invoice",
    periodMonth: month,
    mrr: "0.00",
    ...rest,
  };
}

function fc(o: Partial<FactForecastLine> & { month: string; revenueMtd: string | null }): FactForecastLine {
  const { month, ...rest } = o;
  return {
    source: "Forecast",
    transType: "Forecast",
    scenario: "Board - Forecast",
    period: `${month}-01`,
    periodMonth: month,
    endCustomer: "Acme",
    billableCustomer: null,
    shortCode: null,
    longCode: "PS-1",
    project: null,
    revenueCategory: "Services",
    revenueSubCategory: "Fixed Fee Integration Services",
    dealStatus: null,
    salesStatus: null,
    mrr: "0.00",
    baseAmountExVat: "100000.00",
    invoiceDate: null,
    periodStartDate: null,
    periodEndDate: null,
    ...rest,
  };
}

const psOf = (content: MrrContent, scenario: string, month: string) =>
  content.ps
    .filter((p) => p.scenarioKey === scenario && p.month === month)
    .reduce((acc, p) => acc + Number(p.amount), 0);

describe("PS réels = colonne Revenue MTD par Period", () => {
  it("un contrat de 100 000 répété sur 12 Period avec Revenue MTD 1 000 donne 1 000 par mois", () => {
    const rows = monthRange("2026-01", "2026-12").map((month) => real({ month, revenueMtd: "1000.00" }));
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.ps).toHaveLength(1);
    expect([...actuals.ps[0].values.values()].map((v) => v.toFixed(2))).toEqual(Array(9).fill("1000.00"));
    expect(actuals.report.psAmount).toBe("9000.00");
    expect(actuals.report.noRevenueMtdData).toBe(false);
  });

  it("somme toutes les lignes d'une même cellule (client × code × sous-catégorie × Period)", () => {
    const rows = [
      real({ month: "2026-03", revenueMtd: "400.00" }),
      real({ month: "2026-03", revenueMtd: "600.00", invoiceId: "F2", source: "Legacy" }),
    ];
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.ps[0].values.get("2026-03")?.toFixed(2)).toBe("1000.00");
  });

  it("ne retient que Services / Professional Services : Facilities recharge et Other sont exclus", () => {
    const rows = [
      real({ month: "2026-03", revenueMtd: "100.00" }),
      real({
        month: "2026-03",
        revenueMtd: "200.00",
        invoiceId: "F2",
        longCode: "PS-2",
        revenueCategory: "Professional Services",
      }),
      real({
        month: "2026-03",
        revenueMtd: "9792.00",
        invoiceId: "F3",
        longCode: "FAC-1",
        revenueCategory: "Facilities recharge",
        revenueSubCategory: "Recharge",
      }),
      real({
        month: "2026-03",
        revenueMtd: "5000.00",
        invoiceId: "F4",
        longCode: "OFF-1",
        revenueCategory: "Other",
        revenueSubCategory: "Office lease",
      }),
      real({
        month: "2026-03",
        revenueMtd: "777.00",
        invoiceId: "F5",
        longCode: "LIC-1",
        revenueCategory: "License",
        revenueSubCategory: "Subscription",
        mrr: "777.00",
      }),
    ];
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.ps.map((p) => p.projectCode).sort()).toEqual(["PS-1", "PS-2"]);
    expect(actuals.report.psAmount).toBe("300.00");
    expect(actuals.licensing.map((l) => l.projectCode)).toEqual(["LIC-1"]);
  });

  it("garde un avoir (Revenue MTD négatif) tel quel", () => {
    const rows = [
      real({ month: "2026-03", revenueMtd: "1000.00" }),
      real({ month: "2026-03", revenueMtd: "-400.00", invoiceId: "F2" }),
    ];
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.ps[0].values.get("2026-03")?.toFixed(2)).toBe("600.00");
  });

  it("ignore Base Amount Ex VAT : sans Revenue MTD, aucun PS", () => {
    const rows = [real({ month: "2026-03", revenueMtd: null })];
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.ps).toHaveLength(0);
    expect(actuals.report.noRevenueMtdData).toBe(true);
  });

  it("les mois après la clôture ne sont jamais des PS réels", () => {
    const rows = [real({ month: "2026-10", revenueMtd: "1000.00" })];
    const actuals = deriveActuals(rows, { closingMonth: "2026-09", fromMonth: "2025-12" });
    expect(actuals.ps).toHaveLength(0);
  });

  it("alignement d'un classeur : sans Revenue MTD, les PS du classeur sont conservés", () => {
    const content: MrrContent = {
      horizon: { start: "2025-12", end: "2026-12" },
      scenarios: [{ key: "BC", code: "BC", label: "BC" }],
      lines: [],
      ps: [
        {
          scenarioKey: "BC",
          client: "Acme",
          projectCode: "PS-F",
          projectName: null,
          product: "Conseil",
          month: "2026-02",
          amount: "50.00",
          vatPercent: null,
          source: "import",
          sourceSheet: "PS",
          sourceCell: null,
        },
      ],
    };
    const actuals = deriveActuals([real({ month: "2026-02", revenueMtd: null })], {
      closingMonth: "2026-09",
      fromMonth: "2025-12",
    });
    const aligned = alignActuals(content, actuals);
    expect(aligned.content.ps).toHaveLength(1);
    expect(aligned.report.psKept).toBe(true);
  });
});

describe("PS prévisionnels = Revenue MTD, toutes sources, par scénario", () => {
  const closing = "2026-09";
  const horizon = defaultHorizon(closing);
  const build = (realRows: FactRevenueLine[], forecastRows: FactForecastLine[]) => {
    const actuals = deriveActuals(realRows, { closingMonth: closing, fromMonth: horizon.start });
    const realFuture = deriveActuals(realRows, { closingMonth: horizon.end, fromMonth: "2026-10" });
    const derivation = deriveForecast(forecastRows, { closingMonth: closing, horizon });
    return contentFromFacts(actuals, derivation, DEFAULT_SCENARIOS, horizon, realFuture).content;
  };

  it("ne reprend jamais Base Amount Ex VAT : 12 Period à 100 000 de contrat, Revenue MTD 1 000", () => {
    const rows = monthRange("2027-01", "2027-12").map((month) => fc({ month, revenueMtd: "1000.00" }));
    const derivation = deriveForecast(rows, { closingMonth: closing, horizon });
    const ps = derivation.scenarios[0].ps[0];
    expect([...ps.values.values()].map((v) => v.toFixed(2))).toEqual(Array(12).fill("1000.00"));
    // Ligne sans Revenue MTD mais avec un contrat : ignorée.
    const empty = deriveForecast([fc({ month: "2027-01", revenueMtd: null })], {
      closingMonth: closing,
      horizon,
    });
    expect(empty.scenarios).toHaveLength(0);
  });

  it("mois futur = Revenue MTD réel déjà présent + prévision, par scénario", () => {
    const content = build(
      [real({ month: "2026-11", revenueMtd: "500.00", scenario: "Board - Forecast" })],
      [
        fc({ month: "2026-11", revenueMtd: "1000.00", scenario: "Board - Forecast" }),
        fc({ month: "2026-11", revenueMtd: "2000.00", scenario: "Sales - Forecast" }),
        fc({ month: "2026-12", revenueMtd: "1000.00", scenario: "Board - Forecast" }),
      ],
    );
    const keys = content.scenarios.map((s) => s.key);
    expect(keys).toHaveLength(2);
    const [first, second] = keys;
    expect(psOf(content, first, "2026-11")).toBe(1500);
    expect(psOf(content, second, "2026-11")).toBe(2500);
    expect(psOf(content, first, "2026-12")).toBe(1000);
    // Les mois ≤ clôture ne viennent que du réel.
    expect(psOf(content, first, "2026-09")).toBe(0);
  });

  it("catégories hors Services exclues de la prévision aussi", () => {
    const derivation = deriveForecast(
      [
        fc({ month: "2027-01", revenueMtd: "9792.00", revenueCategory: "Facilities recharge" }),
        fc({
          month: "2027-01",
          revenueMtd: "10.00",
          revenueCategory: "Other",
          revenueSubCategory: "Office lease",
        }),
        fc({ month: "2027-01", revenueMtd: "300.00" }),
      ],
      { closingMonth: closing, horizon },
    );
    expect(derivation.scenarios[0].ps).toHaveLength(1);
    expect(derivation.scenarios[0].ps[0].values.get("2027-01")?.toFixed(2)).toBe("300.00");
  });

  it("garde un avoir de prévision négatif", () => {
    const derivation = deriveForecast(
      [fc({ month: "2027-01", revenueMtd: "1000.00" }), fc({ month: "2027-01", revenueMtd: "-250.00" })],
      { closingMonth: closing, horizon },
    );
    expect(derivation.scenarios[0].ps[0].values.get("2027-01")?.toFixed(2)).toBe("750.00");
  });
});

describe("garde-fous", () => {
  it("avis si les PS d'une année pleine dépassent 3 fois ceux de l'année précédente", () => {
    const row = (year: string, amount: string) => ({
      scenarioKey: "BC",
      client: "Acme",
      projectCode: "PS-1",
      projectName: null,
      product: "x",
      month: `${year}-06`,
      amount,
      vatPercent: null,
      source: "fact_revenue" as const,
      sourceSheet: "Fact_Revenue",
      sourceCell: null,
    });
    const content: MrrContent = {
      horizon: { start: "2025-12", end: "2027-12" },
      scenarios: [{ key: "BC", code: "BC", label: "BC" }],
      lines: [],
      ps: [row("2026", "100.00"), row("2027", "900.00")],
    };
    expect(psYearWarnings(content).map((w) => w.code)).toEqual(["ps_jump"]);
    content.ps[1] = row("2027", "250.00");
    expect(psYearWarnings(content)).toHaveLength(0);
  });

  it("lit Revenue MTD du modèle comme DAX VALUE (texte, virgule décimale, avoir entre parenthèses)", () => {
    const parse = (raw: unknown) =>
      toForecastLine({ Source: "Forecast", "Revenue MTD": raw }).line.revenueMtd;
    expect(parse("1 234,50")).toBe("1234.50");
    expect(parse("(10,00)")).toBe("-10.00");
    expect(parse("")).toBeNull();
    expect(parse(null)).toBeNull();
  });

  it("refuse la création depuis un instantané ancien (sans Revenue MTD) au lieu de se rabattre sur Base Amount", async () => {
    const db = await createTestDb();
    const old = real({ month: "2026-03", revenueMtd: null });
    await storeFactRevenueSnapshot(db, { datasetId: "ds", actor: "t@example.test", lines: [old] });
    await expect(
      createMrrFromFacts(db, { closingMonth: "2026-09", actor: "t@example.test" }),
    ).rejects.toThrow(/Revenue MTD/);
  });

  it("refuse aussi des prévisions anciennes sans Revenue MTD", async () => {
    const db = await createTestDb();
    await storeFactRevenueSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      lines: [real({ month: "2026-03", revenueMtd: "10.00" })],
    });
    await storeFactForecastSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      hasMrrColumn: true,
      discovery: [],
      warnings: [],
      lines: [fc({ month: "2026-11", revenueMtd: null })],
    });
    await expect(
      createMrrFromFacts(db, { closingMonth: "2026-09", actor: "t@example.test" }),
    ).rejects.toThrow(/prévisions Power BI/);
  });

  it("crée le MRR avec des PS issus de Revenue MTD (réel et prévision)", async () => {
    const db = await createTestDb();
    await storeFactRevenueSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      lines: monthRange("2026-01", "2026-12").map((month) => real({ month, revenueMtd: "1000.00" })),
    });
    await storeFactForecastSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      hasMrrColumn: true,
      discovery: [],
      warnings: [],
      lines: [fc({ month: "2026-11", revenueMtd: "800.00" })],
    });
    const created = await createMrrFromFacts(db, { closingMonth: "2026-09", actor: "t@example.test" });
    const { loadVersion } = await import("../server/repository");
    const data = await loadVersion(db, created.versionId);
    const bc = data?.scenarios.find((sc) => sc.code === "BC");
    const total = (month: string) =>
      (data?.ps ?? [])
        .filter((p) => p.scenarioId === bc?.id && p.month === month)
        .reduce((acc, p) => acc + Number(p.amount), 0);
    expect(total("2026-03")).toBe(1000);
    // 2026-11 : réel déjà présent (1 000) + prévision (800).
    expect(total("2026-11")).toBe(1800);
    expect(total("2026-09")).toBe(1000);
  });
});
