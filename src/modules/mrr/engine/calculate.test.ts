import { describe, expect, it } from "vitest";
import { calculateMrr, type MrrInputRow } from "./calculate";
import { movementReport } from "./movements";
import { normalizePeriod, normalizeVat, parseAmount } from "./schema";

// Parité : legacy/tests/test_mrr_input_calculations.py et test_mrr_movements.py
function row(
  month: string,
  amount: unknown,
  { scenario = "BC", opening = undefined as unknown, product = "Produit", frequency = "Monthly" } = {},
): MrrInputRow {
  return {
    scenario,
    client: "Client A",
    projectCode: "PROJ-1",
    product,
    frequency,
    period: month,
    mrr: amount,
    openingMrr: opening,
  };
}

const s = (value: { toFixed: (n: number) => string }) => value.toFixed(2);

describe("calculateMrr (parité calculations.py)", () => {
  it("calcule New, Upsell, Downsell et Churn d'une série stable", () => {
    const result = calculateMrr([
      row("2026-01", "100", { opening: "0" }),
      row("2026-02", "100"),
      row("2026-03", "150"),
      row("2026-04", "60"),
      row("2026-05", "0"),
      row("2026-06", "60"),
    ]);
    expect(result.valid).toBe(true);
    expect(result.rows.map((r) => [s(r.newMrr), s(r.upsell), s(r.downsell), s(r.churn)])).toEqual([
      ["100.00", "0.00", "0.00", "0.00"],
      ["0.00", "0.00", "0.00", "0.00"],
      ["0.00", "50.00", "0.00", "0.00"],
      ["0.00", "0.00", "-90.00", "0.00"],
      ["0.00", "0.00", "0.00", "-60.00"],
      ["60.00", "0.00", "0.00", "0.00"],
    ]);
    expect(result.rows.every((r) => r.bridgeGap.eq(0) && r.identityGap.eq(0))).toBe(true);
  });

  it("n'invente pas de New avec la convention d'ouverture de référence", () => {
    const result = calculateMrr([row("2026-01", "100")], { openingConvention: "reference" });
    expect(result.valid).toBe(true);
    expect(s(result.rows[0].previousMrr)).toBe("100.00");
    expect(result.rows[0].newMrr.eq(0)).toBe(true);
  });

  it("traite les scénarios indépendamment", () => {
    const result = calculateMrr([
      row("2026-01", "100", { scenario: "BC" }),
      row("2026-01", "250", { scenario: "MC" }),
    ]);
    expect(result.valid).toBe(true);
    expect(Object.fromEntries(result.rows.map((r) => [r.scenario, s(r.newMrr)]))).toEqual({
      BC: "100.00",
      MC: "250.00",
    });
  });

  it("bloque les mois manquants, doublons et montants vides", () => {
    const result = calculateMrr([
      row("2026-01", "100"),
      row("2026-03", "90"),
      row("2026-03", "90"),
      row("2026-04", ""),
    ]);
    const codes = new Set(result.issues.map((issue) => issue.code));
    for (const code of ["MISSING_PERIOD", "DUPLICATE_PERIOD", "MISSING_MRR"])
      expect(codes.has(code)).toBe(true);
    expect(result.valid).toBe(false);
  });

  it("lit exactement les montants décimaux et européens", () => {
    const result = calculateMrr([row("01/2026", "1.234,56", { opening: "0" })]);
    expect(result.valid).toBe(true);
    expect(s(result.rows[0].mrr)).toBe("1234.56");
  });

  it("refuse une périodicité inconnue et une fréquence variable", () => {
    expect(calculateMrr([row("2026-01", "1", { frequency: "Mensuel" })]).issues[0].code).toBe(
      "INVALID_FREQUENCY",
    );
    const result = calculateMrr([row("2026-01", "1"), row("2026-02", "1", { frequency: "Annual" })]);
    expect(result.issues.some((issue) => issue.code === "INCONSISTENT_FREQUENCY")).toBe(true);
  });
});

describe("normalisation (parité schema.py)", () => {
  it("arrondit au centime demi loin de zéro", () => {
    expect(parseAmount("2,345")?.toFixed(2)).toBe("2.35");
    expect(parseAmount("-2.345")?.toFixed(2)).toBe("-2.35");
    expect(parseAmount("1 234,5")?.toFixed(2)).toBe("1234.50");
    expect(parseAmount("")).toBeNull();
    expect(() => parseAmount("abc")).toThrow();
    expect(() => parseAmount(true)).toThrow();
    expect(() => parseAmount("NaN")).toThrow();
    expect(() => parseAmount(Number.POSITIVE_INFINITY)).toThrow();
  });

  it("normalise les mois", () => {
    expect(normalizePeriod("2026-1")).toBe("2026-01");
    expect(normalizePeriod("15/03/2026")).toBe("2026-03");
    expect(normalizePeriod("03-2026")).toBe("2026-03");
    expect(normalizePeriod(new Date(Date.UTC(2026, 9, 1)))).toBe("2026-10");
    expect(() => normalizePeriod("2026-13")).toThrow();
    expect(() => normalizePeriod(null)).toThrow();
  });

  // Parité test_mrr_vat.py::test_invalid_vat_is_not_rounded_or_inferred
  it.each([5, 0.2, 20.001, true, "inf", "custom"])("refuse la TVA %s", (value) => {
    expect(() => normalizeVat(value)).toThrow();
  });

  it("distingue TVA inconnue et zéro", () => {
    expect(normalizeVat(null)).toBeNull();
    expect(normalizeVat("")).toBeNull();
    expect(normalizeVat("0")?.toString()).toBe("0");
    expect(normalizeVat("20,0")?.toString()).toBe("20");
  });
});

describe("movementReport (parité movements.py)", () => {
  const rows = (values: unknown[], scenario = "BC"): MrrInputRow[] =>
    values.map((value, index) => ({
      scenario,
      client: "Client",
      projectCode: "P",
      product: "Licence",
      frequency: "Monthly",
      period: `2027-${String(index + 1).padStart(2, "0")}`,
      mrr: value,
    }));

  it("publie des mouvements signés et omet le mois stable", () => {
    const { movements, issues } = movementReport(rows([100, 120, 120, 90, 0]));
    expect(issues).toEqual([]);
    expect(movements.map((m) => m.movement)).toEqual(["New", "Upsell", "Downsell", "Churn"]);
    expect(movements.map((m) => m.amount.toNumber())).toEqual([100, 20, -30, -90]);
    expect(movements.map((m) => m.period)).toEqual(["2027-01", "2027-02", "2027-04", "2027-05"]);
  });

  it("garde les scénarios indépendants et ne modifie pas les entrées", () => {
    const source = [...rows([100, 120]), ...rows([200, 200], "SF")];
    const copy = JSON.stringify(source);
    const { movements } = movementReport(source);
    expect(JSON.stringify(source)).toBe(copy);
    expect(movements.filter((m) => m.scenario === "SF")).toHaveLength(1);
    expect(
      movements.filter((m) => m.movement === "Upsell").reduce((acc, m) => acc + m.amount.toNumber(), 0),
    ).toBe(20);
  });

  it("respecte une ouverture explicite au centime", () => {
    const { movements } = movementReport([
      {
        scenario: "BC",
        client: "C",
        projectCode: "P",
        product: "L",
        frequency: "Monthly",
        period: "2027-01",
        mrr: "100.01",
        openingMrr: "100",
      },
    ]);
    expect(movements[0].movement).toBe("Upsell");
    expect(movements[0].amount.toFixed(2)).toBe("0.01");
  });

  it("ne publie rien pour une saisie invalide", () => {
    const three = rows([100, 120, 150]);
    for (const source of [rows([100, null, 120]), [...rows([100]), ...rows([100])], [three[0], three[2]]]) {
      const { movements, issues } = movementReport(source);
      expect(movements).toEqual([]);
      expect(issues.some((issue) => issue.blocking)).toBe(true);
    }
  });

  it("un MRR négatif (avoir) est un avertissement, jamais bloquant", () => {
    const { issues } = movementReport(rows([100, -1]));
    const negative = issues.filter((issue) => issue.code === "NEGATIVE_MRR");
    expect(negative).toHaveLength(1);
    expect(negative[0]).toMatchObject({ severity: "WARNING", blocking: false });
    expect(issues.some((issue) => issue.blocking)).toBe(false);
  });

  it("ne crée pas de mouvement pour une saisie vide ou nulle", () => {
    for (const source of [[], rows([0, 0])]) {
      const { movements, issues } = movementReport(source);
      expect(movements).toEqual([]);
      expect(issues).toEqual([]);
    }
  });
});
