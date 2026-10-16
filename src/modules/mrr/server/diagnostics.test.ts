import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { monthRange } from "@/lib/core/dates";
import { createTestDb } from "@/lib/db/testing";
import { storeFactForecastSnapshot } from "@/lib/integrations/powerbi/fact-forecast";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { rawCellStats, storeFactRevenueSnapshot } from "@/lib/integrations/powerbi/fact-revenue";
import { buildMonthlyCells, loadDiagnostics, lookupCodes, monthlyCsv } from "./diagnostics";
import { getForecastSources, setForecastSources } from "./settings";

function real(month: string, mrr: string | null, over: Partial<FactRevenueLine> = {}): FactRevenueLine {
  return {
    invoiceId: "F1",
    invoiceLineId: "1",
    endCustomer: "Client",
    billableCustomer: null,
    shortCode: null,
    longCode: "OVH-FR-X",
    project: "Hébergement",
    revenueCategory: "Licensing",
    revenueSubCategory: "Hosting",
    vatRate: null,
    invoiceDate: "2026-01-02",
    accrualDate: null,
    periodStartDate: null,
    periodEndDate: null,
    dueDate: null,
    datePaid: null,
    paymentTerms: null,
    paymentStatus: null,
    baseAmountExVat: null,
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
    ...over,
  };
}

function fc(month: string, mrr: string | null, over: Partial<FactForecastLine> = {}): FactForecastLine {
  return {
    source: "Forecast",
    transType: "Forecast",
    scenario: "Base case",
    period: `${month}-01`,
    periodMonth: month,
    endCustomer: "Client",
    billableCustomer: null,
    shortCode: null,
    longCode: "OVH-FR-X",
    project: null,
    revenueCategory: "Licensing",
    revenueSubCategory: "Hosting",
    dealStatus: null,
    salesStatus: null,
    mrr,
    baseAmountExVat: null,
    invoiceDate: null,
    periodStartDate: null,
    periodEndDate: null,
    ...over,
  };
}

describe("contrôle Fact_Revenue", () => {
  // OVH-FR-X : 28 500 jusqu'en juin 2026 puis plus rien ; un second code stable.
  const realRows = [
    ...monthRange("2026-01", "2026-06").map((m) => real(m, "28500.00")),
    ...monthRange("2026-01", "2026-09").map((m) =>
      real(m, "1000.00", { longCode: "AUTRE-1", invoiceId: "F2" }),
    ),
    // Une ligne sans MRR et une période illisible.
    real("2026-02", null, { invoiceId: "F3", longCode: "VIDE" }),
    real("2026-02", "5.00", {
      invoiceId: "F4",
      longCode: "SANSP",
      periodMonth: null,
      period: "n'importe quoi",
    }),
  ];
  const forecastRows = monthRange("2026-10", "2026-12").map((m) => fc(m, "1000.00", { longCode: "AUTRE-1" }));

  it("agrège Source × Scénario × Period, compte les anomalies et propose le CSV mensuel", async () => {
    const db = await createTestDb();
    await storeFactRevenueSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      lines: realRows,
      hasMrrColumn: true,
      stats: {
        rawCells: rawCellStats(realRows),
        emptyMrr: 1,
        unreadableMrr: 0,
        unreadablePeriod: 1,
        collapsed: 3,
      },
    });
    await storeFactForecastSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      lines: forecastRows,
      hasMrrColumn: true,
      discovery: [],
      warnings: [],
    });
    const data = await loadDiagnostics(db);
    expect(data.quality).toMatchObject({
      realRows: realRows.length,
      forecastRows: 3,
      realEmptyMrr: 1,
      realUnreadablePeriod: 1,
      collapsed: 3,
      duplicateGroups: 0,
    });
    const realRow = data.table.find((r) => r.origin === "Réel");
    expect(realRow?.source).toBe("Pennylane");
    expect(realRow?.months.get("2026-02")?.mrr.toFixed(2)).toBe("29500.00");
    expect(data.table.find((r) => r.origin === "Prévision")?.months.get("2026-11")?.rows).toBe(1);
    expect(data.real.sources).toEqual([{ value: "Pennylane", rows: realRows.length }]);
    expect(data.forecast.origins[0]).toMatchObject({ source: "Forecast", transType: "Forecast", rows: 3 });

    const cells = buildMonthlyCells(data.real_, data.forecast_);
    const ovh = cells.filter((c) => c.code === "OVH-FR-X" && c.month === "2026-06");
    expect(ovh).toEqual([
      expect.objectContaining({ origin: "Réel", subCategory: "Hosting", mrr: "28500.00", rows: 1 }),
    ]);
    const csv = monthlyCsv(cells);
    expect(
      csv.startsWith(
        "﻿Origine;Source;TransType;Scenario;Long code;Categorie;Sous-categorie;Period;Lignes;MRR;Revenue MTD",
      ),
    ).toBe(true);
    expect(csv).toContain(
      "Réel;Pennylane;Invoice;Base case;OVH-FR-X;Licensing;Hosting;2026-06;1;28500.00;0.00",
    );
  });

  it("détecte les doublons (facture, ligne, Period) qui restent après extraction", async () => {
    const db = await createTestDb();
    const dup = [real("2026-03", "10.00"), real("2026-03", "12.00")];
    await storeFactRevenueSnapshot(db, { datasetId: "ds", actor: "t@example.test", lines: dup });
    const data = await loadDiagnostics(db);
    expect(data.quality.duplicateGroups).toBe(1);
    expect(data.quality.duplicateRows).toBe(2);
    expect(data.quality.duplicateExamples[0]).toMatchObject({ rows: 2, mrr: "22.00" });
  });

  it("recherche par Long code : MRR mensuel par sous-catégorie et mouvement détecté (churn en juillet)", async () => {
    const found = lookupCodes(realRows, forecastRows, "ovh", "2026-09", null);
    expect(found.matches).toEqual(["OVH-FR-X"]);
    const lookup = found.lookups[0];
    const bc = lookup.scenarios.find((s) => s.key === "BC");
    expect(bc).toBeTruthy();
    const index = (m: string) => bc?.months.indexOf(m) ?? -1;
    expect(bc?.total[index("2026-06")]).toBe("28500.00");
    expect(bc?.total[index("2026-07")]).toBe("0.00");
    expect(bc?.types[index("2026-07")]).toBe("Churn");
    expect(bc?.delta[index("2026-07")]).toBe("-28500.00");
    expect(lookup.realRaw[0]).toMatchObject({ product: "Hosting" });
    expect(lookup.realRaw[0].values["2026-03"]).toBe("28500.00");
    expect(lookupCodes(realRows, forecastRows, "zzz", "2026-09", null).matches).toEqual([]);
  });

  it("enregistre et relit les sources de prévision retenues", async () => {
    const db = await createTestDb();
    expect(await getForecastSources(db)).toBeNull();
    await setForecastSources(db, ["Forecast"], "t@example.test");
    expect(await getForecastSources(db)).toEqual(["Forecast"]);
    await setForecastSources(db, null, "t@example.test");
    expect(await getForecastSources(db)).toBeNull();
  });
});
