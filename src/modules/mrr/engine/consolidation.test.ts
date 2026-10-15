import { describe, expect, it } from "vitest";
import type { MrrInputRow } from "./calculate";
import { calculateMrr } from "./calculate";
import { consolidate, type PsInputRow } from "./consolidation";
import { buildSummary } from "./controls";

// Parité : legacy/tests/test_ps_consolidation.py et test_mrr_input_summary.py
function inputs(months: number[] = Array.from({ length: 12 }, (_, i) => i + 1), scenario = "BC") {
  const month = (m: number) => `2026-${String(m).padStart(2, "0")}`;
  const mrr: MrrInputRow[] = months.map((m) => ({
    scenario: "BC",
    client: "Client",
    projectCode: "P",
    product: "Licence",
    frequency: "Annual",
    period: month(m),
    mrr: 100,
  }));
  const ps: PsInputRow[] = months.map((m) => ({
    scenario,
    client: "Client",
    period: month(m),
    amountHt: 10,
  }));
  return { mrr, ps };
}

describe("consolidate (parité consolidation.py)", () => {
  it("additionne les mois, sans ARR ni mouvements", () => {
    const { mrr, ps } = inputs();
    const row = consolidate(mrr, ps).annual[0];
    expect(row.recurring?.toNumber()).toBe(1200);
    expect(row.ps?.toNumber()).toBe(120);
    expect(row.total?.toNumber()).toBe(1320);
    expect(row.decemberMrr?.toNumber()).toBe(100);
    expect(row.decemberArr?.toNumber()).toBe(1200);
    expect(row.coverage).toBe("Année complète");
  });

  it("n'impute ni année partielle ni mois manquant", () => {
    const { mrr, ps } = inputs([1, 2]);
    let report = consolidate(mrr, ps);
    expect(report.annual[0].total?.toNumber()).toBe(220);
    expect(report.annual[0].decemberMrr).toBeNull();
    report = consolidate(mrr, ps.slice(0, 1));
    expect(report.annual[0].total).toBeNull();
  });

  it("ne fusionne pas trois scénarios sans correspondance explicite", () => {
    const { mrr, ps } = inputs([1], "High - Sales");
    expect(consolidate(mrr, ps).annual.every((row) => row.total === null)).toBe(true);
    expect(consolidate(mrr, ps, { "High - Sales": "BC" }).annual[0].total?.toNumber()).toBe(110);
    expect(() =>
      consolidate(mrr, [...ps, { ...ps[0], scenario: "Low - Cash" }], {
        "High - Sales": "BC",
        "Low - Cash": "BC",
      }),
    ).toThrow(/fusionnés/);
  });

  it("exclut les libellés PS du MRR et bloque les chevauchements", () => {
    const { mrr, ps } = inputs([1]);
    const marked = { ...mrr[0], product: "Professional services", mrr: 10 };
    expect(consolidate([...mrr, marked], ps).annual[0].total?.toNumber()).toBe(110);
    const overlap = { ...ps[0], projectCode: "P", product: "Licence" };
    const report = consolidate(mrr, [overlap]);
    expect(report.annual[0].total).toBeNull();
    expect(report.controls.some((c) => c.code === "CHEVAUCHEMENT")).toBe(true);
    expect(consolidate([...mrr, ...mrr], ps).annual[0].total).toBeNull();
  });

  it("ne masque pas un mois manquant d'une série par un autre client", () => {
    const { mrr, ps } = inputs([1, 2, 3]);
    const report = consolidate([...mrr, { ...mrr[0], client: "Autre" }, { ...mrr[2], client: "Autre" }], ps);
    expect(report.annual[0].total).toBeNull();
    expect(report.controls.some((c) => c.code === "MOIS_MRR_MANQUANT")).toBe(true);
  });
});

describe("buildSummary (parité summary.py)", () => {
  it("sépare stocks et flux", () => {
    const rows: MrrInputRow[] = [
      {
        scenario: "BC",
        client: "A",
        projectCode: "P",
        product: "X",
        frequency: "Monthly",
        period: "2026-01",
        mrr: "100",
        openingMrr: "0",
      },
      {
        scenario: "BC",
        client: "A",
        projectCode: "P",
        product: "X",
        frequency: "Monthly",
        period: "2026-02",
        mrr: "150",
      },
    ];
    const calc = calculateMrr(rows);
    const summary = buildSummary(rows, calc.rows, { calculationIssues: calc.issues });
    expect(summary.totals[0].finalStock.toFixed(2)).toBe("150.00");
    expect(summary.totals[0].upsell.toFixed(2)).toBe("50.00");
    expect(summary.controls.find((c) => c.label === "Doublons identité/scénario/mois")?.count).toBe(0);
  });
});
