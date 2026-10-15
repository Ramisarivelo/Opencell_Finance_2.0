import { describe, expect, it } from "vitest";
import type { MrrInputRow } from "./calculate";
import { type MovementOperation, MovementOperationError, simulateMovement } from "./operations";

// Parité : legacy/tests/test_mrr_movement_operations.py
const MONTHS = ["2026-12", "2027-01", "2027-02", "2027-03"];

function series(amounts: unknown[], scenario = "BC", product = "Licence"): MrrInputRow[] {
  return amounts.map((amount, index) => ({
    scenario,
    client: "Client",
    projectCode: "P",
    product,
    frequency: "Monthly",
    period: MONTHS[index],
    mrr: amount,
  }));
}

function op(overrides: Partial<MovementOperation> = {}): MovementOperation {
  return {
    scenario: "BC",
    client: "Client",
    projectCode: "P",
    product: "Licence",
    period: "2027-01",
    action: "cancel",
    movement: "Upsell",
    scope: "future",
    ...overrides,
  };
}

const amounts = (result: ReturnType<typeof simulateMovement>) =>
  result.afterRows.map((row) => row.mrr?.toNumber() ?? null);

describe("simulateMovement (parité movement_operations.py)", () => {
  it("annule l'upsell de janvier en préservant l'upsell de mars et l'autre scénario", () => {
    const source = [...series([100, 120, 120, 150]), ...series([200, 220, 220, 250], "SF")];
    const original = JSON.stringify(source);
    const result = simulateMovement(source, op());
    expect(amounts(result)).toEqual([100, 100, 100, 130, 200, 220, 220, 250]);
    expect(JSON.stringify(source)).toBe(original);
    const march = result.afterCalculated.find((row) => row.scenario === "BC" && row.period === "2027-03");
    expect(march?.upsell.toNumber()).toBe(30);
    expect(result.affectedPeriods).toHaveLength(3);
    expect(result.afterCalculated.every((row) => row.bridgeGap.eq(0) && row.identityGap.eq(0))).toBe(true);
  });

  it.each([
    ["month", undefined, [100, 100, 120, 150]],
    ["period", "2027-02", [100, 100, 100, 150]],
  ])("signale le successeur d'une portée %s", (scope, end, expected) => {
    const result = simulateMovement(series([100, 120, 120, 150]), op({ scope, endPeriod: end }));
    expect(amounts(result)).toEqual(expected);
    expect(result.notes.some((note) => note.includes("compensatoire"))).toBe(true);
    expect(
      result.changes.some(
        (change) => change.period > result.affectedPeriods[result.affectedPeriods.length - 1],
      ),
    ).toBe(true);
  });

  it("modifie avec un montant de remplacement, pas un incrément", () => {
    const result = simulateMovement(series([100, 120, 120, 150]), op({ action: "modify", amount: "30,01" }));
    expect(result.delta.toFixed(2)).toBe("10.01");
    expect(amounts(result)).toEqual([100, 130.01, 130.01, 160.01]);
  });

  it.each([
    "Monthly",
    "Annual",
    "Semi-annual",
    "Quarterly",
  ])("traite la fréquence %s comme un attribut de série", (frequency) => {
    const source = [...series([100, 120, 120, 150]), ...series([200, 220, 220, 250], "SF")];
    const result = simulateMovement(source, op({ action: "modify", amount: 30, scope: "month", frequency }));
    expect(amounts(result)).toEqual([100, 130, 120, 150, 200, 220, 220, 250]);
    expect(result.afterRows.filter((r) => r.scenario === "BC").every((r) => r.frequency === frequency)).toBe(
      true,
    );
    expect(result.afterRows.filter((r) => r.scenario === "SF").every((r) => r.frequency === "Monthly")).toBe(
      true,
    );
  });

  it("conserve la fréquence lors d'une suppression", () => {
    const result = simulateMovement(series([100, 120, 120]), op({ frequency: "Annual" }));
    expect(result.afterRows.every((row) => row.frequency === "Monthly")).toBe(true);
  });

  it("refuse une fréquence inconnue", () => {
    expect(() => simulateMovement(series([100, 120]), op({ frequency: "invalid" }))).toThrow(/Fréquence/);
  });

  it.each([
    ["New", [0, 0, 0, 0], 50, [0, 50, 50, 50]],
    ["Upsell", [100, 100, 100, 100], 20, [100, 120, 120, 120]],
    ["Downsell", [100, 100, 100, 100], -20, [100, 80, 80, 80]],
    ["Churn", [100, 100, 100, 100], -100, [100, 0, 0, 0]],
  ])("ajoute un %s", (movement, source, amount, expected) => {
    const result = simulateMovement(series(source as number[]), op({ action: "add", movement, amount }));
    expect(amounts(result)).toEqual(expected);
  });

  it.each([
    ["New", [0, 100, 100, 130], [0, 0, 0, 30]],
    ["Downsell", [100, 80, 80, 90], [100, 100, 100, 110]],
    ["Churn", [100, 0, 0, 20], [100, 100, 100, 120]],
  ])("annule un %s et reclasse si nécessaire", (movement, source, expected) => {
    const result = simulateMovement(series(source as number[]), op({ movement }));
    expect(amounts(result)).toEqual(expected);
  });

  it("accepte delete comme alias de cancel", () => {
    const result = simulateMovement(series([100, 120, 120, 150]), op({ action: "delete", amount: null }));
    expect(amounts(result)).toEqual([100, 100, 100, 130]);
  });

  it("refuse atomiquement un MRR induit négatif", () => {
    const source = series([100, 120, 0, 50]);
    const original = JSON.stringify(source);
    expect(() => simulateMovement(source, op())).toThrow(/négatif/);
    expect(JSON.stringify(source)).toBe(original);
  });

  it.each([
    series([100, null, 120]),
    series([100, -10]),
    [...series([100, 120]), ...series([100, 120])],
    [series([100, 120, 130])[0], series([100, 120, 130])[2]],
  ])("refuse une source invalide", (...source) => {
    expect(() => simulateMovement(source, op())).toThrow(MovementOperationError);
  });

  it.each([
    op({ action: "add", amount: 20 }),
    op({ movement: "New" }),
    op({ action: "modify", amount: -20 }),
    op({ action: "modify", amount: 0 }),
    op({ amount: 10 }),
    op({ scope: "period" }),
    op({ scope: "period", endPeriod: "2028-01" }),
    op({ scope: "period", endPeriod: "2026-12" }),
    op({ scope: "month", endPeriod: "2027-02" }),
    op({ period: "2028-01" }),
    op({ scenario: "SF" }),
    op({ scope: "unknown" }),
    op({ movement: "Carry-over" }),
    op({ action: "modify", amount: "NaN" }),
  ])("refuse une demande invalide (%#)", (operation) => {
    expect(() => simulateMovement(series([100, 120, 120, 150]), operation)).toThrow(MovementOperationError);
  });

  it.each([
    ["New", 20],
    ["Churn", -20],
    ["Downsell", -100],
  ])("refuse un type incohérent (%s)", (movement, amount) => {
    expect(() => simulateMovement(series([100, 100]), op({ action: "add", movement, amount }))).toThrow(
      /incompatible/,
    );
  });

  it("préserve l'ouverture explicite et normalise le mois", () => {
    const source = [{ ...series([120])[0], openingMrr: 100 }];
    const result = simulateMovement(source, op({ period: "2026-12-15" }));
    expect(amounts(result)).toEqual([100]);
    expect(result.afterRows[0].openingMrr?.toNumber()).toBe(100);
    expect(result.operation.period).toBe("2026-12");
  });

  it("ne modifie pas un autre produit", () => {
    const source = [...series([100, 120, 120, 150]), ...series([10, 10, 10, 10], "BC", "Autre")];
    expect(amounts(simulateMovement(source, op())).slice(4)).toEqual([10, 10, 10, 10]);
  });
});
