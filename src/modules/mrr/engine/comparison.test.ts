import { describe, expect, it } from "vitest";
import type { MrrInputRow } from "./calculate";
import { annualImpact, compareMrr, comparisonScope } from "./comparison";
import { simulateMovement } from "./operations";

// Parité : legacy/tests/test_mrr_comparison.py et test_mrr_impact.py
function rows(values: unknown[], scenario = "BC", client = "Alpiq"): MrrInputRow[] {
  return values.map((value, index) => ({
    scenario,
    client,
    projectCode: "P",
    product: "Licence",
    frequency: "Monthly",
    period: `2026-${String(index + 1).padStart(2, "0")}`,
    mrr: value,
  }));
}

describe("compareMrr (parité comparison.py)", () => {
  it.each([
    ["add", [100, 100, 100], 20],
    ["modify", [100, 120, 120], 30],
    ["cancel", [100, 120, 120], null],
  ])("rapproche l'opération %s et inclut le mois compensatoire", (action, values, amount) => {
    const original = [...rows(values as number[]), ...rows([200, 200, 200], "SF")];
    const simulation = simulateMovement(original, {
      scenario: "BC",
      client: "Alpiq",
      projectCode: "P",
      product: "Licence",
      period: "2026-02",
      action,
      movement: "Upsell",
      scope: "month",
      amount,
    });
    const { summary, detail, issues } = compareMrr(original, simulation.afterRows);
    expect(issues).toEqual([]);
    expect(new Set(detail.map((d) => d.scenario))).toEqual(new Set(["BC"]));
    expect(new Set(detail.map((d) => d.month))).toEqual(new Set(["2026-02", "2026-03"]));
    for (const total of summary) {
      const selected = comparisonScope(detail, total.scenario, total.month, total.metric);
      expect(
        selected.reduce((acc, r) => acc.plus(r.delta), total.delta.minus(total.delta)).eq(total.delta),
      ).toBe(true);
      expect(selected.reduce((acc, r) => acc + r.proposed.toNumber(), 0)).toBe(total.proposed.toNumber());
    }
  });

  it("compte les nouveaux clients et les changements de fréquence seuls", () => {
    const fresh = [
      ...rows([1000], "BC", "Alpiq"),
      ...rows([1000], "BC", "Babuillo"),
      ...rows([1000], "BC", "Rakoto"),
    ];
    let result = compareMrr([], fresh);
    expect(result.issues).toEqual([]);
    expect(result.summary.find((s) => s.metric === "New")?.proposed.toNumber()).toBe(3000);
    expect(new Set(result.detail.map((d) => d.status))).toEqual(new Set(["Ajoutée"]));
    result = compareMrr(
      fresh,
      fresh.map((r) => ({ ...r, frequency: "Annual" })),
    );
    expect(result.detail.length).toBeGreaterThan(0);
    expect(result.detail.every((d) => d.delta.eq(0))).toBe(true);
    expect(new Set(result.detail.map((d) => d.proposedFrequency))).toEqual(new Set(["Annual"]));
  });

  it("ne traite pas un manquant comme zéro et ignore l'identique", () => {
    let result = compareMrr([], rows([null]));
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.summary).toEqual([]);
    result = compareMrr(rows([100]), rows([100]));
    expect(result.issues).toEqual([]);
    expect(result.detail).toEqual([]);
  });
});

describe("annualImpact (parité impact.py)", () => {
  const year = (values: unknown[], scenario = "BC", product = "Licence") =>
    values.map((value, index) => ({
      scenario,
      client: "Client",
      projectCode: "P",
      product,
      frequency: "Monthly",
      period: `2026-${String(index + 1).padStart(2, "0")}`,
      mrr: value,
    }));

  it("calcule stock, cumul, ARR et mouvements sur une année complète", () => {
    const result = annualImpact(year(Array(12).fill(100)), year([120, ...Array(11).fill(100)]));
    expect(result.valid).toBe(true);
    const row = result.rows[0];
    expect(row.fullYear).toBe(true);
    expect(row.decemberBefore?.toNumber()).toBe(100);
    expect(row.decemberDelta?.toNumber()).toBe(0);
    expect(row.monthlyDelta.toNumber()).toBe(20);
    expect(row.arrDelta?.toNumber()).toBe(0);
    expect(row.movements.New.impact.toNumber()).toBe(20);
    expect(row.movements.Downsell.impact.toNumber()).toBe(-20);
  });

  it("signale explicitement les séries nouvelles ou supprimées", () => {
    const added = annualImpact([], year(Array(12).fill(100))).rows[0];
    expect(added.status.startsWith("Nouvelle série")).toBe(true);
    expect(added.decemberBefore?.toNumber()).toBe(0);
    expect(added.decemberDelta?.toNumber()).toBe(100);
    const removed = annualImpact(year(Array(12).fill(100)), []).rows[0];
    expect(removed.status.startsWith("Série supprimée")).toBe(true);
    expect(removed.arrDelta?.toNumber()).toBe(-1200);
  });

  it("n'invente ni décembre ni zéro sur une année partielle", () => {
    const result = annualImpact(year([100, 100, 100]), year([100, 120, 100]));
    const row = result.rows[0];
    expect(result.valid).toBe(true);
    expect(row.fullYear).toBe(false);
    expect(row.decemberBefore).toBeNull();
    expect(row.decemberAfter).toBeNull();
    expect(row.arrDelta).toBeNull();
    expect(row.missingMonths).toContain("04");
    expect(result.issues.some((issue) => issue.code === "PARTIAL_YEAR")).toBe(true);
  });

  it("sépare scénarios et produits", () => {
    const result = annualImpact(year(Array(12).fill(100)), year(Array(12).fill(120), "SF", "Other"));
    expect(result.rows).toHaveLength(2);
    expect(new Set(result.rows.map((r) => r.scenario))).toEqual(new Set(["BC", "SF"]));
  });

  it("bloque un doublon et ne publie rien", () => {
    const source = year(Array(12).fill(100));
    const result = annualImpact([...source, ...source], source);
    expect(result.valid).toBe(false);
    expect(result.rows).toEqual([]);
  });
});
