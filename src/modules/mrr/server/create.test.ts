import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { createTestDb } from "@/lib/db/testing";
import { storeFactForecastSnapshot } from "@/lib/integrations/powerbi/fact-forecast";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { storeFactRevenueSnapshot } from "@/lib/integrations/powerbi/fact-revenue";
import type { MrrContent } from "../engine/model";
import { computeScenario } from "../engine/scenario";
import { createMrrFromFacts, createMrrFromImport } from "./create";
import { loadVersion } from "./repository";

function invoice(month: string, amount: string, overrides: Partial<FactRevenueLine> = {}): FactRevenueLine {
  return {
    invoiceId: `F-${month}-${overrides.longCode ?? "P-1"}`,
    invoiceLineId: "1",
    endCustomer: "Acme",
    billableCustomer: "Acme SAS",
    shortCode: "AC",
    longCode: "P-1",
    project: "Plateforme",
    revenueCategory: "Licensing",
    revenueSubCategory: "Subscription",
    vatRate: "0.2",
    invoiceDate: `${month}-15`,
    accrualDate: null,
    periodStartDate: `${month}-01`,
    periodEndDate: `${month}-28`,
    dueDate: null,
    datePaid: null,
    paymentTerms: null,
    paymentStatus: null,
    baseAmountExVat: amount,
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: "Base case",
    source: "Pennylane",
    period: `${month}-01`,
    periodMonth: month,
    mrr: amount,
    revenueMtd: amount,
    ...overrides,
  };
}

function forecast(overrides: Partial<FactForecastLine>): FactForecastLine {
  return {
    source: "Forecast",
    transType: "Forecast",
    scenario: "Base case",
    period: "2026-06-01",
    periodMonth: "2026-06",
    endCustomer: "Acme",
    billableCustomer: null,
    shortCode: "AC",
    longCode: "P-1",
    project: "Plateforme",
    revenueCategory: "Licensing",
    revenueSubCategory: "Subscription",
    dealStatus: null,
    salesStatus: null,
    mrr: "150.00",
    revenueMtd: "150.00",
    baseAmountExVat: null,
    invoiceDate: null,
    periodStartDate: null,
    periodEndDate: null,
    ...overrides,
  };
}

const content: MrrContent = {
  horizon: { start: "2025-12", end: "2026-12" },
  scenarios: [{ key: "BC", code: "BC", label: "Board - Forecast" }],
  lines: [
    {
      scenarioKey: "BC",
      client: "Acme",
      projectCode: "P-1",
      projectName: null,
      product: "Subscription",
      startDate: null,
      frequency: "Monthly",
      vatPercent: "20",
      origin: "import",
      values: {
        "2025-12": "50.00",
        "2026-01": "50.00",
        "2026-02": "50.00",
        "2026-03": "50.00",
        "2026-04": "70.00",
        "2026-05": "70.00",
      },
    },
  ],
  ps: [],
};

describe("création d'un brouillon depuis un classeur importé", () => {
  it("sans instantané Fact_Revenue : réels du classeur conservés, avec avertissement", async () => {
    const db = await createTestDb();
    const created = await createMrrFromImport(db, {
      content,
      closingMonth: "2026-03",
      label: "Import : test",
      actor: "t@example.test",
    });
    expect(created.aligned).toBe(false);
    expect(created.warnings.join(" ")).toContain("Aligner sur Fact_Revenue");
    const data = await loadVersion(db, created.versionId);
    expect(data?.version.actualsSource).toBe("import");
    expect(data?.lines[0].values["2026-02"]).toBe("50.00");
  });

  it("avec un instantané : les mois réels viennent de Fact_Revenue, la prévision du classeur reste", async () => {
    const db = await createTestDb();
    await storeFactRevenueSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      lines: [invoice("2026-01", "100.00"), invoice("2026-02", "100.00"), invoice("2026-03", "120.00")],
    });
    const created = await createMrrFromImport(db, {
      content,
      closingMonth: "2026-03",
      actor: "t@example.test",
    });
    expect(created.aligned).toBe(true);
    // Le classeur dit 50 à la clôture, Fact_Revenue 120 : l'écart est signalé, jamais silencieux.
    expect(created.warnings.join(" ")).toContain("diffère entre le classeur et Fact_Revenue");
    const data = await loadVersion(db, created.versionId);
    expect(data?.version.actualsSource).toBe("fact_revenue");
    const values = data?.lines.find((l) => l.projectCode === "P-1")?.values ?? {};
    expect(values["2026-01"]).toBe("100.00");
    expect(values["2026-03"]).toBe("120.00");
    expect(values["2025-12"]).toBeUndefined();
    // Prévision du classeur conservée.
    expect(values["2026-04"]).toBe("70.00");
  });

  it("la création de l'import et du seed passent par la même fonction (mouvements DAX dérivés)", async () => {
    const db = await createTestDb();
    const created = await createMrrFromImport(db, {
      content,
      closingMonth: "2026-03",
      actor: "t@example.test",
    });
    const data = await loadVersion(db, created.versionId);
    const computation = computeScenario(data?.lines ?? [], data?.horizon ?? content.horizon, "2026-03");
    expect(computation.monthly.find((m) => m.month === "2026-04")?.upsell.toFixed(2)).toBe("20.00");
  });
});

describe("création à partir de Power BI : réels + prévisions du modèle", () => {
  const facts = [invoice("2026-01", "100.00"), invoice("2026-02", "100.00"), invoice("2026-03", "100.00")];

  it("charge les mois de prévision par scénario depuis Fact_Revenue (hors Pennylane / Legacy)", async () => {
    const db = await createTestDb();
    await storeFactRevenueSnapshot(db, { datasetId: "ds", actor: "t@example.test", lines: facts });
    await storeFactForecastSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      hasMrrColumn: true,
      discovery: [],
      warnings: [],
      lines: [
        forecast({ periodMonth: "2026-06", mrr: "150.00" }),
        forecast({ periodMonth: "2026-07", mrr: "150.00" }),
        forecast({ periodMonth: "2026-06", mrr: "90.00", scenario: "Sales case" }),
        // Nouveau code présent seulement dans le modèle : MRR mensuel par Period (jamais un montant étalé).
        ...["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"].map((m) =>
          forecast({ longCode: "P-NEW", mrr: "200.00", periodMonth: m, revenueSubCategory: "Hosting" }),
        ),
        // Licensing sans MRR : jamais dérivé du montant HT.
        forecast({
          longCode: "P-AMOUNT",
          mrr: null,
          periodMonth: "2026-07",
          baseAmountExVat: "1200.00",
        }), // Ligne hors Licensing sans MRR : ignorée (une ligne à MRR non nul compterait, comme la somme DAX).
        forecast({ longCode: "P-OTHER", revenueCategory: "Hardware", revenueSubCategory: "Box", mrr: null }),
      ],
    });
    const created = await createMrrFromFacts(db, { closingMonth: "2026-03", actor: "t@example.test" });
    expect(created.report.forecast?.scenarios.map((s) => s.code).sort()).toEqual(["BC", "SF"]);
    const data = await loadVersion(db, created.versionId);
    const bc = data?.scenarios.find((s) => s.code === "BC");
    const mc = data?.scenarios.find((s) => s.code === "SF");
    expect(bc && mc).toBeTruthy();
    const bcLines = data?.lines.filter((l) => l.scenarioId === bc?.id) ?? [];
    const p1 = bcLines.find((l) => l.projectCode === "P-1");
    // Réels de Fact_Revenue, prévision du modèle, prolongement à plat des autres mois.
    expect(p1?.values["2026-03"]).toBe("100.00");
    expect(p1?.values["2026-06"]).toBe("150.00");
    expect(p1?.values["2026-07"]).toBe("150.00");
    expect(p1?.values["2026-05"]).toBe("100.00");
    const hosting = bcLines.find((l) => l.projectCode === "P-NEW");
    expect(hosting?.values["2026-07"]).toBe("200.00");
    expect(hosting?.values["2026-12"]).toBe("200.00");
    expect(hosting?.values["2026-03"]).toBeUndefined();
    expect(bcLines.some((l) => l.projectCode === "P-OTHER")).toBe(false);
    expect(bcLines.some((l) => l.projectCode === "P-AMOUNT")).toBe(false);
    // Mois où Power BI ne porte plus P-1 mais porte P-NEW : P-1 vaut 0 (arrêt au mois exact).
    expect(p1?.values["2026-08"]).toBeUndefined();
    const mcLine = data?.lines.find((l) => l.scenarioId === mc?.id && l.projectCode === "P-1");
    expect(mcLine?.values["2026-06"]).toBe("90.00");
    expect(data?.version.actualsSource).toBe("fact_revenue");
  });

  it("sans prévision extraite : mois réels seuls, prévision à plat, message explicite", async () => {
    const db = await createTestDb();
    await storeFactRevenueSnapshot(db, { datasetId: "ds", actor: "t@example.test", lines: facts });
    const created = await createMrrFromFacts(db, { closingMonth: "2026-03", actor: "t@example.test" });
    expect(created.warnings.join(" ")).toContain("Prévisions Power BI non extraites");
    const data = await loadVersion(db, created.versionId);
    expect(data?.scenarios.map((s) => s.code).sort()).toEqual(["BC", "SF"]);
    expect(data?.lines.find((l) => l.projectCode === "P-1")?.values["2026-09"]).toBe("100.00");
  });

  it("refuse sans instantané des factures réelles", async () => {
    const db = await createTestDb();
    await expect(
      createMrrFromFacts(db, { closingMonth: "2026-03", actor: "t@example.test" }),
    ).rejects.toThrow(/Fact_Revenue/);
  });
});
