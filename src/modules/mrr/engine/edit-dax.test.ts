import { describe, expect, it } from "vitest";
import { type EditContext, planEdit, previewImpact } from "./edit";
import type { MrrLine } from "./model";
import { MovementOperationError } from "./operations";
import { computeScenario } from "./scenario";

const horizon = { start: "2025-12", end: "2026-12" };
const closingMonth = "2026-04";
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

function line(id: string, code: string, product: string, from: string, amount: string): MrrLine {
  return {
    id,
    scenarioId: "s1",
    client: `Client ${id}`,
    projectCode: code,
    product,
    frequency: "Monthly",
    vatPercent: "20",
    origin: "manual",
    position: 0,
    values: Object.fromEntries(months.filter((m) => m >= from).map((m) => [m, amount])),
  };
}

const lines = [
  line("old", "P-OLD", "Licence", "2025-12", "1000.00"),
  line("new", "P-NEW", "Licence", "2026-03", "100.00"),
  line("pair-a", "P-PAIR", "A", "2025-12", "100.00"),
  line("pair-b", "P-PAIR", "B", "2025-12", "100.00"),
];
const ctx = (overrides: Partial<EditContext> = {}): EditContext => ({
  scenarioId: "s1",
  lines,
  horizon,
  closingMonth,
  ...overrides,
});

function after(plan: ReturnType<typeof planEdit>) {
  return computeScenario(plan.afterLines, horizon, closingMonth);
}

describe("édition d'un mouvement : l'effet dérivé suit la règle DAX", () => {
  it("un Upsell saisi sur un code créé dans l'année est classé New, avec avertissement", () => {
    const plan = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "new",
      month: "2026-07",
      amount: "50",
      scope: "future",
    });
    const july = after(plan).monthly.find((b) => b.month === "2026-07");
    expect(july?.newMrr.toFixed(2)).toBe("50.00");
    expect(july?.upsell.toFixed(2)).toBe("0.00");
    expect(plan.notes.join(" ")).toContain("sera classé New");
    expect(plan.notes.join(" ")).toContain("nouveau en 2026");
    expect(plan.meta.type).toBe("New");
    const before = computeScenario(lines, horizon, closingMonth);
    const impact = previewImpact(
      before.monthly,
      lines,
      plan.afterLines,
      plan.changedLineIds,
      horizon,
      closingMonth,
    );
    const row = impact.rows.find((r) => r.month === "2026-07");
    expect(row?.before.newMrr.toFixed(2)).toBe("0.00");
    expect(row?.after.newMrr.toFixed(2)).toBe("50.00");
    expect(row?.after.closing.minus(row.before.closing).toFixed(2)).toBe("50.00");
  });

  it("un Upsell sur un code déjà actif reste un Upsell, sans avertissement de reclassement", () => {
    const plan = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "old",
      month: "2026-07",
      amount: "200",
      scope: "future",
    });
    expect(
      after(plan)
        .monthly.find((b) => b.month === "2026-07")
        ?.upsell.toFixed(2),
    ).toBe("200.00");
    expect(plan.notes.join(" ")).not.toContain("sera classé");
  });

  it("un nouveau produit ajouté à un code actif est un Upsell du code", () => {
    const plan = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "New",
      lineId: null,
      newLine: {
        client: "Client old",
        projectCode: "P-OLD",
        product: "Module",
        frequency: "Monthly",
        vatPercent: "20",
      },
      month: "2026-08",
      amount: "300",
      scope: "future",
    });
    const august = after(plan).monthly.find((b) => b.month === "2026-08");
    expect(august?.newMrr.toFixed(2)).toBe("0.00");
    expect(august?.upsell.toFixed(2)).toBe("300.00");
    expect(plan.notes.join(" ")).toContain("sera classé Upsell");
    expect(plan.patch.lines?.create).toHaveLength(1);
  });

  it("modifier le montant d'un mouvement du code ajuste la ligne choisie", () => {
    const added = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "old",
      month: "2026-07",
      amount: "200",
      scope: "future",
    });
    const next = planEdit(ctx({ lines: added.afterLines }), {
      kind: "movement",
      action: "modify",
      type: "Upsell",
      lineId: "old",
      month: "2026-07",
      amount: "120",
      scope: "future",
    });
    expect(
      after(next)
        .monthly.find((b) => b.month === "2026-07")
        ?.upsell.toFixed(2),
    ).toBe("120.00");
  });

  it("supprimer un mouvement d'un code multi-lignes annule l'écart de toutes ses lignes", () => {
    const grown = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "pair-a",
      month: "2026-06",
      amount: "40",
      scope: "future",
    });
    const both = planEdit(ctx({ lines: grown.afterLines }), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "pair-b",
      month: "2026-06",
      amount: "60",
      scope: "future",
    });
    expect(
      after(both)
        .monthly.find((b) => b.month === "2026-06")
        ?.upsell.toFixed(2),
    ).toBe("100.00");
    const cancelled = planEdit(ctx({ lines: both.afterLines }), {
      kind: "movement",
      action: "cancel",
      type: "Upsell",
      lineId: "pair-a",
      month: "2026-06",
      scope: "future",
    });
    expect(after(cancelled).movements.filter((m) => m.projectCode === "P-PAIR")).toEqual([]);
  });

  it("refuse un mois réel ; un MRR négatif n'est qu'un avertissement (avoir ?)", () => {
    expect(() =>
      planEdit(ctx(), {
        kind: "movement",
        action: "add",
        type: "Upsell",
        lineId: "old",
        month: "2026-04",
        amount: "10",
        scope: "future",
      }),
    ).toThrow(MovementOperationError);
    const plan = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Churn",
      lineId: "new",
      month: "2026-07",
      amount: "-500",
      scope: "future",
    });
    expect(plan.notes.some((note) => /négatif.*avoir/.test(note))).toBe(true);
    expect(plan.patch.values?.some((v) => v.amount.startsWith("-"))).toBe(true);
  });

  it("un Churn total puis le même mois suivant : classification recalculée signalée", () => {
    const plan = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Churn",
      lineId: "old",
      month: "2026-07",
      amount: "-1000",
      scope: "month",
    });
    const comp = after(plan);
    expect(comp.monthly.find((b) => b.month === "2026-07")?.churn.toFixed(2)).toBe("-1000.00");
    // Le mois suivant, le code revient : reprise d'un code créé avant l'horizon = Reactivation.
    expect(comp.monthly.find((b) => b.month === "2026-08")?.reactivation.toFixed(2)).toBe("1000.00");
    expect(plan.notes.join(" ")).toContain("Classification recalculée");
  });

  it("indépendance des scénarios : le même code se classe selon son propre historique", () => {
    const bc = [line("a", "P-X", "Licence", "2026-02", "100.00")];
    const sf = [line("b", "P-X", "Licence", "2025-12", "100.00")];
    const c1 = computeScenario(bc, horizon, closingMonth);
    const c2 = computeScenario(sf, horizon, closingMonth);
    expect(c1.monthly.find((b) => b.month === "2026-02")?.newMrr.toFixed(2)).toBe("100.00");
    expect(c2.monthly.every((b) => b.newMrr.eq(0))).toBe(true);
  });
});
