import { describe, expect, it } from "vitest";
import { monthRange } from "@/lib/core/dates";
import {
  addableYears,
  extendHorizonWithCarryOver,
  HorizonError,
  planLastYearRemoval,
  removeLastYear,
} from "./horizon";
import type { MrrContent } from "./model";
import { computeScenario } from "./scenario";

const horizon = { start: "2025-12", end: "2027-12" };
const closing = "2026-04";

function content(): MrrContent {
  const months = monthRange(horizon.start, horizon.end);
  const level = (from: string, amount: string, until?: string) =>
    Object.fromEntries(months.filter((m) => m >= from && (!until || m <= until)).map((m) => [m, amount]));
  const base = { frequency: "Monthly" as const, vatPercent: "20" as const, origin: "manual" as const };
  return {
    horizon,
    scenarios: [
      { key: "BC", code: "BC", label: "Board" },
      { key: "SF", code: "SF", label: "Sales" },
    ],
    lines: [
      {
        ...base,
        scenarioKey: "BC",
        client: "A",
        projectCode: "P-1",
        product: "Lic",
        values: level("2025-12", "100.00"),
      },
      {
        ...base,
        scenarioKey: "BC",
        client: "B",
        projectCode: "P-2",
        product: "Lic",
        values: level("2026-03", "50.00", "2027-06"),
      },
      {
        ...base,
        scenarioKey: "SF",
        client: "A",
        projectCode: "P-1",
        product: "Lic",
        values: level("2025-12", "180.00"),
      },
    ],
    ps: [
      {
        scenarioKey: "BC",
        client: "A",
        projectCode: "PS-1",
        product: "Conseil",
        month: "2027-03",
        amount: "900.00",
        vatPercent: "20",
        source: "manual",
        sourceSheet: null,
        sourceCell: null,
      },
    ],
  };
}

describe("extendHorizonWithCarryOver", () => {
  it("ajoute 2028 : chaque ligne reporte décembre 2027 sur janvier à décembre 2028, tous scénarios", () => {
    const ext = extendHorizonWithCarryOver(content(), 2028);
    expect(ext.horizon).toEqual({ start: "2025-12", end: "2028-12" });
    expect(ext.addedYears).toEqual([2028]);
    expect(ext.addedMonths).toHaveLength(12);
    const [bc1, bc2, sf1] = ext.content.lines;
    for (const month of monthRange("2028-01", "2028-12")) {
      expect(bc1.values[month]).toBe("100.00");
      expect(sf1.values[month]).toBe("180.00");
      // Une ligne à 0 en décembre 2027 reste à 0.
      expect(bc2.values[month]).toBeUndefined();
    }
    expect(ext.carriedLines).toBe(2);
    // Les valeurs d'origine sont intactes.
    expect(bc1.values["2027-12"]).toBe("100.00");
    expect(bc2.values["2027-06"]).toBe("50.00");
  });

  it("PS non reportés : aucun PS dans l'année ajoutée, ceux d'origine conservés", () => {
    const ext = extendHorizonWithCarryOver(content(), 2028);
    expect(ext.content.ps).toHaveLength(1);
    expect(ext.content.ps.some((p) => p.month.startsWith("2028-"))).toBe(false);
  });

  it("saut de plusieurs années : les années intermédiaires sont créées", () => {
    const ext = extendHorizonWithCarryOver(content(), 2030);
    expect(ext.addedYears).toEqual([2028, 2029, 2030]);
    expect(ext.addedMonths).toHaveLength(36);
    expect(ext.horizon.end).toBe("2030-12");
    expect(ext.content.lines[0].values["2029-06"]).toBe("100.00");
    expect(ext.content.lines[0].values["2030-12"]).toBe("100.00");
  });

  it("ne modifie pas l'entrée et refuse une année déjà couverte ou trop lointaine", () => {
    const source = content();
    extendHorizonWithCarryOver(source, 2028);
    expect(source.horizon.end).toBe("2027-12");
    expect(source.lines[0].values["2028-01"]).toBeUndefined();
    expect(() => extendHorizonWithCarryOver(content(), 2027)).toThrow(HorizonError);
    expect(() => extendHorizonWithCarryOver(content(), 2040)).toThrow(/dix ans|10 ans/);
    expect(addableYears(horizon)[0]).toBe(2028);
    expect(addableYears(horizon).at(-1)).toBe(2035);
  });

  it("horizon ne finissant pas en décembre : l'année en cours est complétée au même niveau", () => {
    const partial = content();
    partial.horizon = { start: "2025-12", end: "2027-09" };
    const ext = extendHorizonWithCarryOver(partial, 2028);
    expect(ext.addedMonths[0]).toBe("2027-10");
    expect(ext.sourceMonth).toBe("2027-09");
    expect(ext.content.lines[0].values["2027-10"]).toBe("100.00");
  });

  it("les nouveaux mois sont tous de la prévision, et le MRR reste plat (aucun mouvement ajouté)", () => {
    const ext = extendHorizonWithCarryOver(content(), 2029);
    const computed = computeScenario(
      ext.content.lines
        .filter((l) => l.scenarioKey === "BC")
        .map((l, index) => ({
          ...l,
          id: `l${index}`,
          scenarioId: "s",
          position: index,
        })),
      ext.horizon,
      closing,
    );
    const added = computed.monthly.filter((b) => b.month >= "2028-01");
    expect(added).toHaveLength(24);
    expect(added.every((b) => !b.actual)).toBe(true);
    // Reprise du niveau de décembre 2027 : le pont de janvier 2028 n'a que du report.
    expect(added.every((b) => b.upsell.eq(0) && b.downsell.eq(0) && b.churn.eq(0) && b.newMrr.eq(0))).toBe(
      true,
    );
    expect(added[0].closing.toFixed(2)).toBe(
      computed.monthly.find((b) => b.month === "2027-12")?.closing.toFixed(2),
    );
  });
});

describe("retrait de la dernière année", () => {
  it("retire une année ajoutée et intacte (retour exact au contenu d'avant)", () => {
    const original = content();
    const ext = extendHorizonWithCarryOver(original, 2029);
    const removed = removeLastYear(ext.content, closing);
    expect(removed.horizon.end).toBe("2028-12");
    const again = removeLastYear(removed, closing);
    expect(again.horizon.end).toBe("2027-12");
    expect(again.lines.map((l) => l.values)).toEqual(original.lines.map((l) => l.values));
  });

  it("refuse si une ligne a été modifiée dans l'année, en nommant la ligne", () => {
    const ext = extendHorizonWithCarryOver(content(), 2028);
    ext.content.lines[0].values["2028-05"] = "130.00";
    const plan = planLastYearRemoval(ext.content, closing);
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.reason).toContain("a été modifiée");
      expect(plan.reason).toContain("P-1");
    }
    expect(() => removeLastYear(ext.content, closing)).toThrow(HorizonError);
  });

  it("refuse si une ligne reportée à 0 reçoit un MRR dans l'année", () => {
    const ext = extendHorizonWithCarryOver(content(), 2028);
    ext.content.lines[1].values["2028-11"] = "20.00";
    expect(planLastYearRemoval(ext.content, closing).ok).toBe(false);
  });

  it("refuse si des PS existent dans l'année", () => {
    const ext = extendHorizonWithCarryOver(content(), 2028);
    ext.content.ps.push({ ...ext.content.ps[0], month: "2028-02" });
    const plan = planLastYearRemoval(ext.content, closing);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toContain("Professional Services");
  });

  it("refuse de descendre sous l'horizon de base de la clôture", () => {
    const plan = planLastYearRemoval(content(), closing);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toContain("horizon de base");
  });
});
