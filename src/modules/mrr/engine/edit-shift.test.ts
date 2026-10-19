import { describe, expect, it } from "vitest";
import { monthRange } from "@/lib/core/dates";
import { type EditContext, inversePatch, planEdit, previewImpact } from "./edit";
import type { MrrLine } from "./model";
import { MovementOperationError } from "./operations";
import { computeScenario } from "./scenario";

const horizon = { start: "2025-12", end: "2027-06" };
const closingMonth = "2026-04";
const months = monthRange(horizon.start, horizon.end);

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

const base = [
  line("old", "P-OLD", "Licence", "2025-12", "1000.00"),
  line("late", "P-LATE", "Licence", "2026-12", "100.00"),
  line("pair-a", "P-PAIR", "A", "2025-12", "100.00"),
  line("pair-b", "P-PAIR", "B", "2025-12", "100.00"),
];
const ctx = (lines: MrrLine[] = base, overrides: Partial<EditContext> = {}): EditContext => ({
  scenarioId: "s1",
  lines,
  horizon,
  closingMonth,
  ...overrides,
});
const mrrOf = (lines: MrrLine[], id: string, month: string) =>
  lines.find((l) => l.id === id)?.values[month] ?? "0";
const bridge = (lines: MrrLine[], month: string) =>
  computeScenario(lines, horizon, closingMonth).monthly.find((b) => b.month === month);

function shift(lines: MrrLine[], from: string, to: string, type: string) {
  return planEdit(ctx(lines), {
    kind: "movement",
    action: "shift",
    type: type as "Upsell",
    lineId: "old",
    month: from,
    toMonth: to,
    scope: "future",
  });
}

/** Base + Upsell +500 en juin 2026 (niveau 1 500 à partir de juin). */
function withUpsellJune() {
  return planEdit(ctx(), {
    kind: "movement",
    action: "add",
    type: "Upsell",
    lineId: "old",
    month: "2026-06",
    amount: "500",
    scope: "future",
  }).afterLines;
}

describe("décalage d'un mouvement dans le temps", () => {
  it("un Upsell décalé plus tard : le niveau revient avant, les mois suivants gardent le niveau final", () => {
    const lines = withUpsellJune();
    const plan = shift(lines, "2026-06", "2026-08", "Upsell");
    const out = plan.afterLines;
    expect(mrrOf(out, "old", "2026-05")).toBe("1000.00");
    expect(mrrOf(out, "old", "2026-06")).toBe("1000.00");
    expect(mrrOf(out, "old", "2026-07")).toBe("1000.00");
    expect(mrrOf(out, "old", "2026-08")).toBe("1500.00");
    expect(mrrOf(out, "old", "2027-06")).toBe("1500.00");
    expect(bridge(out, "2026-06")?.upsell.toFixed(2)).toBe("0.00");
    expect(bridge(out, "2026-08")?.upsell.toFixed(2)).toBe("500.00");
    expect(plan.summary).toMatch(/^Décalage de l'Upsell de juin à août 2026/);
    expect(plan.meta).toMatchObject({
      action: "shift",
      month: "2026-06",
      toMonth: "2026-08",
      type: "Upsell",
    });
    // Valeurs touchées : uniquement juin et juillet.
    expect(plan.patch.values?.map((v) => v.month).sort()).toEqual(["2026-06", "2026-07"]);
  });

  it("un Upsell décalé plus tôt : le niveau monte dès le mois d'arrivée", () => {
    const lines = withUpsellJune();
    const plan = shift(lines, "2026-06", "2026-05", "Upsell");
    expect(mrrOf(plan.afterLines, "old", "2026-05")).toBe("1500.00");
    expect(bridge(plan.afterLines, "2026-05")?.upsell.toFixed(2)).toBe("500.00");
    expect(bridge(plan.afterLines, "2026-06")?.upsell.toFixed(2)).toBe("0.00");
    expect(mrrOf(plan.afterLines, "old", "2027-06")).toBe("1500.00");
  });

  it("refuse de décaler avant ou sur la clôture (mois réels)", () => {
    const lines = withUpsellJune();
    expect(() => shift(lines, "2026-06", "2026-04", "Upsell")).toThrow(MovementOperationError);
    expect(() => shift(lines, "2026-06", "2026-04", "Upsell")).toThrow(/réel/);
  });

  it("refuse un mois d'arrivée hors horizon, identique, ou un mouvement inexistant", () => {
    const lines = withUpsellJune();
    expect(() => shift(lines, "2026-06", "2027-09", "Upsell")).toThrow(/hors de l'horizon/);
    expect(() => shift(lines, "2026-06", "2026-06", "Upsell")).toThrow(/rien à décaler/);
    expect(() => shift(lines, "2026-09", "2026-10", "Upsell")).toThrow(/n'existe pas/);
  });

  it("collision : deux mouvements du code sur le mois d'arrivée sont combinés, avec avertissement", () => {
    const first = withUpsellJune();
    const both = planEdit(ctx(first), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "old",
      month: "2026-08",
      amount: "300",
      scope: "future",
    }).afterLines;
    const plan = shift(both, "2026-06", "2026-08", "Upsell");
    expect(bridge(plan.afterLines, "2026-08")?.upsell.toFixed(2)).toBe("800.00");
    expect(bridge(plan.afterLines, "2026-06")?.upsell.toFixed(2)).toBe("0.00");
    expect(mrrOf(plan.afterLines, "old", "2027-06")).toBe("1800.00");
    expect(plan.notes.join(" ")).toContain("comporte déjà un mouvement");
    expect(plan.notes.join(" ")).toContain("+800");
  });

  it("Churn décalé plus tard : la ligne reste active jusqu'au nouveau mois d'arrêt", () => {
    const churned = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Churn",
      lineId: "old",
      month: "2026-07",
      amount: "-1000",
      scope: "future",
    }).afterLines;
    const plan = shift(churned, "2026-07", "2026-09", "Churn");
    expect(mrrOf(plan.afterLines, "old", "2026-08")).toBe("1000.00");
    expect(mrrOf(plan.afterLines, "old", "2026-09")).toBe("0");
    expect(bridge(plan.afterLines, "2026-09")?.churn.toFixed(2)).toBe("-1000.00");
    expect(bridge(plan.afterLines, "2026-07")?.churn.toFixed(2)).toBe("0.00");
    expect(plan.meta.toType).toBe("Churn");
  });

  it("Downsell décalé plus tôt", () => {
    const down = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Downsell",
      lineId: "old",
      month: "2026-09",
      amount: "-200",
      scope: "future",
    }).afterLines;
    const plan = shift(down, "2026-09", "2026-06", "Downsell");
    expect(bridge(plan.afterLines, "2026-06")?.downsell.toFixed(2)).toBe("-200.00");
    expect(bridge(plan.afterLines, "2026-09")?.downsell.toFixed(2)).toBe("0.00");
  });

  it("un code multi-lignes : chaque ligne qui bouge est décalée", () => {
    let lines = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "pair-a",
      month: "2026-06",
      amount: "40",
      scope: "future",
    }).afterLines;
    lines = planEdit(ctx(lines), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "pair-b",
      month: "2026-06",
      amount: "60",
      scope: "future",
    }).afterLines;
    const plan = planEdit(ctx(lines), {
      kind: "movement",
      action: "shift",
      type: "Upsell",
      lineId: "pair-a",
      month: "2026-06",
      toMonth: "2026-07",
      scope: "future",
    });
    expect(bridge(plan.afterLines, "2026-07")?.upsell.toFixed(2)).toBe("100.00");
    expect(bridge(plan.afterLines, "2026-06")?.upsell.toFixed(2)).toBe("0.00");
    expect(plan.changedLineIds.sort()).toEqual(["pair-a", "pair-b"]);
  });

  it("un New décalé dans l'année suivante : l'année de création change et le reclassement est signalé", () => {
    // P-LATE : New de 100 en décembre 2026 ; ajout d'un +50 en février 2027 (Upsell : code créé en 2026).
    const lines = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "late",
      month: "2027-02",
      amount: "50",
      scope: "future",
    }).afterLines;
    const before = computeScenario(lines, horizon, closingMonth);
    expect(before.monthly.find((b) => b.month === "2027-02")?.upsell.toFixed(2)).toBe("50.00");
    const plan = planEdit(ctx(lines), {
      kind: "movement",
      action: "shift",
      type: "New",
      lineId: "late",
      month: "2026-12",
      toMonth: "2027-01",
      scope: "future",
    });
    const out = plan.afterLines;
    expect(mrrOf(out, "late", "2026-12")).toBe("0");
    expect(mrrOf(out, "late", "2027-01")).toBe("100.00");
    // Le code est créé en 2027 : sa variation de février 2027 devient un New.
    expect(bridge(out, "2027-01")?.newMrr.toFixed(2)).toBe("100.00");
    expect(bridge(out, "2027-02")?.newMrr.toFixed(2)).toBe("50.00");
    expect(bridge(out, "2027-02")?.upsell.toFixed(2)).toBe("0.00");
    const notes = plan.notes.join(" ");
    expect(notes).toContain("l'année de création passe de 2026 à 2027");
    expect(notes).toContain("Upsell → New");
    // L'aperçu du pont couvre les deux mois d'un seul coup.
    const impact = previewImpact(
      before.monthly,
      lines,
      plan.afterLines,
      plan.changedLineIds,
      horizon,
      closingMonth,
    );
    const rows = impact.rows.map((r) => r.month);
    expect(rows).toContain("2026-12");
    expect(rows).toContain("2027-01");
  });

  it("un Upsell décalé dans une autre année reste un Upsell pour un code créé avant", () => {
    const lines = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "old",
      month: "2026-12",
      amount: "100",
      scope: "future",
    }).afterLines;
    const plan = shift(lines, "2026-12", "2027-01", "Upsell");
    expect(bridge(plan.afterLines, "2027-01")?.upsell.toFixed(2)).toBe("100.00");
    expect(plan.notes.join(" ")).not.toContain("année de création");
  });

  it("un décalage qui rendrait un niveau négatif est accepté avec un avertissement (avoir ?)", () => {
    // Upsell +500 en juin puis Downsell −1 200 en juillet : reculer l'Upsell à août rendrait juillet négatif.
    let lines = withUpsellJune();
    lines = planEdit(ctx(lines), {
      kind: "movement",
      action: "add",
      type: "Downsell",
      lineId: "old",
      month: "2026-07",
      amount: "-1200",
      scope: "future",
    }).afterLines;
    const plan = shift(lines, "2026-06", "2026-09", "Upsell");
    expect(plan.notes.some((note) => /négatif.*avoir/.test(note))).toBe(true);
  });

  it("le patch inverse restaure exactement les valeurs d'origine (annulation)", () => {
    const lines = withUpsellJune();
    const plan = shift(lines, "2026-06", "2026-08", "Upsell");
    const undo = inversePatch(lines, plan.patch, {});
    const restored = lines.map((l) => ({ ...l, values: { ...l.values } }));
    for (const v of undo.values ?? []) {
      const target = restored.find((l) => l.id === v.lineId);
      if (!target) throw new Error("ligne absente");
      if (v.amount === "0") delete target.values[v.month];
      else target.values[v.month] = v.amount;
    }
    expect(restored.find((l) => l.id === "old")?.values).toEqual(lines.find((l) => l.id === "old")?.values);
  });
});

/** Décalage ET nouveau montant dans la même édition. */
function shiftAmount(
  lines: MrrLine[],
  from: string,
  to: string,
  type: string,
  amount: string,
  lang?: "en" | "fr",
) {
  return planEdit(ctx(lines, { lang }), {
    kind: "movement",
    action: "shift",
    type: type as "Upsell",
    lineId: "old",
    month: from,
    toMonth: to,
    amount,
    scope: "future",
  });
}

describe("décalage et montant dans la même édition", () => {
  it("plus tard : le niveau revient avant, le nouveau montant s'applique dès le mois d'arrivée", () => {
    const lines = withUpsellJune();
    const plan = shiftAmount(lines, "2026-06", "2026-08", "Upsell", "800");
    const out = plan.afterLines;
    expect(mrrOf(out, "old", "2026-05")).toBe("1000.00");
    expect(mrrOf(out, "old", "2026-06")).toBe("1000.00");
    expect(mrrOf(out, "old", "2026-07")).toBe("1000.00");
    expect(mrrOf(out, "old", "2026-08")).toBe("1800.00");
    expect(mrrOf(out, "old", "2027-06")).toBe("1800.00");
    expect(bridge(out, "2026-06")?.upsell.toFixed(2)).toBe("0.00");
    expect(bridge(out, "2026-08")?.upsell.toFixed(2)).toBe("800.00");
    expect(plan.meta).toMatchObject({
      action: "shift",
      month: "2026-06",
      toMonth: "2026-08",
      before: "500.00",
      after: "800.00",
    });
    expect(plan.summary).toMatch(/^Décalage de l'Upsell de juin à août 2026 et montant \+500\s€ → \+800\s€/);
    expect(plan.notes.join(" ")).toContain("passe de +500");
    expect(plan.patch.values?.map((v) => v.month).sort()).toEqual([
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
      "2027-01",
      "2027-02",
      "2027-03",
      "2027-04",
      "2027-05",
      "2027-06",
    ]);
  });

  it("plus tôt : le niveau monte dès le mois d'arrivée avec le nouveau montant", () => {
    const lines = withUpsellJune();
    const plan = shiftAmount(lines, "2026-06", "2026-05", "Upsell", "300");
    const out = plan.afterLines;
    expect(mrrOf(out, "old", "2026-05")).toBe("1300.00");
    expect(mrrOf(out, "old", "2026-06")).toBe("1300.00");
    expect(mrrOf(out, "old", "2027-06")).toBe("1300.00");
    expect(bridge(out, "2026-05")?.upsell.toFixed(2)).toBe("300.00");
    expect(bridge(out, "2026-06")?.upsell.toFixed(2)).toBe("0.00");
  });

  it("un montant identique au montant actuel équivaut à un décalage simple", () => {
    const lines = withUpsellJune();
    const plain = shift(lines, "2026-06", "2026-08", "Upsell");
    const same = shiftAmount(lines, "2026-06", "2026-08", "Upsell", "500");
    expect(same.patch).toEqual(plain.patch);
    expect(same.summary).toBe(plain.summary);
  });

  it("collision : le nouveau montant est combiné au mouvement du mois d'arrivée", () => {
    const first = withUpsellJune();
    const both = planEdit(ctx(first), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "old",
      month: "2026-08",
      amount: "300",
      scope: "future",
    }).afterLines;
    const plan = shiftAmount(both, "2026-06", "2026-08", "Upsell", "700");
    expect(bridge(plan.afterLines, "2026-08")?.upsell.toFixed(2)).toBe("1000.00");
    expect(plan.notes.join(" ")).toContain("comporte déjà un mouvement");
    expect(plan.notes.join(" ")).toContain("+1");
  });

  it("changement d'année de création avec un nouveau montant : le reclassement tient compte du montant", () => {
    const lines = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "late",
      month: "2027-02",
      amount: "50",
      scope: "future",
    }).afterLines;
    const plan = planEdit(ctx(lines), {
      kind: "movement",
      action: "shift",
      type: "New",
      lineId: "late",
      month: "2026-12",
      toMonth: "2027-01",
      amount: "120",
      scope: "future",
    });
    const out = plan.afterLines;
    expect(mrrOf(out, "late", "2026-12")).toBe("0");
    expect(mrrOf(out, "late", "2027-01")).toBe("120.00");
    expect(bridge(out, "2027-01")?.newMrr.toFixed(2)).toBe("120.00");
    expect(bridge(out, "2027-02")?.newMrr.toFixed(2)).toBe("50.00");
    expect(plan.notes.join(" ")).toContain("l'année de création passe de 2026 à 2027");
  });

  it("valide le signe du montant, le non-zéro et les niveaux négatifs", () => {
    const lines = withUpsellJune();
    expect(() => shiftAmount(lines, "2026-06", "2026-08", "Upsell", "-100")).toThrow(/positifs/);
    expect(() => shiftAmount(lines, "2026-06", "2026-08", "Upsell", "0")).toThrow(/non nul/);
    const down = planEdit(ctx(), {
      kind: "movement",
      action: "add",
      type: "Downsell",
      lineId: "old",
      month: "2026-09",
      amount: "-200",
      scope: "future",
    }).afterLines;
    expect(
      shiftAmount(down, "2026-09", "2026-06", "Downsell", "-5000").notes.some((n) =>
        /négatif.*avoir/.test(n),
      ),
    ).toBe(true);
    expect(shiftAmount(down, "2026-09", "2026-06", "Downsell", "-300").meta).toMatchObject({
      before: "-200.00",
      after: "-300.00",
    });
  });

  it("le montant seul (même mois) et le décalage seul gardent leur comportement", () => {
    const lines = withUpsellJune();
    const modify = planEdit(ctx(lines), {
      kind: "movement",
      action: "modify",
      type: "Upsell",
      lineId: "old",
      month: "2026-06",
      amount: "700",
      scope: "future",
    });
    expect(mrrOf(modify.afterLines, "old", "2026-06")).toBe("1700.00");
    expect(() => shiftAmount(lines, "2026-06", "2026-06", "Upsell", "700")).toThrow(/rien à décaler/);
  });

  it("annulation : le patch inverse restaure les valeurs d'origine", () => {
    const lines = withUpsellJune();
    const plan = shiftAmount(lines, "2026-06", "2026-08", "Upsell", "800");
    const undo = inversePatch(lines, plan.patch, {});
    const restored = lines.map((l) => ({ ...l, values: { ...l.values } }));
    for (const v of undo.values ?? []) {
      const target = restored.find((l) => l.id === v.lineId);
      if (!target) throw new Error("ligne absente");
      if (v.amount === "0") delete target.values[v.month];
      else target.values[v.month] = v.amount;
    }
    expect(restored.find((l) => l.id === "old")?.values).toEqual(lines.find((l) => l.id === "old")?.values);
  });

  it("l'anglais : résumé, erreurs et notes sont rédigés en anglais", () => {
    const lines = withUpsellJune();
    const plan = shiftAmount(lines, "2026-06", "2026-08", "Upsell", "800", "en");
    expect(plan.summary).toMatch(/^Shift of the Upsell from June to August 2026 and amount \+€500 → \+€800/);
    expect(plan.notes.join(" ")).toContain("MRR level");
    expect(() => shiftAmount(lines, "2026-06", "2026-04", "Upsell", "800", "en")).toThrow(/actual month/);
    expect(() => shiftAmount(lines, "2026-06", "2026-08", "Upsell", "-1", "en")).toThrow(/positive/);
  });
});
