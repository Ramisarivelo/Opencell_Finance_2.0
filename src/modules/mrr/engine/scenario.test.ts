import { describe, expect, it } from "vitest";
import { type Dec, ZERO } from "@/lib/core/money";
import { moduleConsolidation } from "./consolidation";
import { checkVersion } from "./controls";
import { type EditContext, planEdit, previewImpact } from "./edit";
import type { MrrLine, PsRow, VersionData } from "./model";
import { listNegatives, type NegativeAck } from "./negatives";
import { MovementOperationError } from "./operations";
import {
  breakdownSeries,
  carryOverLines,
  clientBridges,
  computeScenario,
  fiscalYears,
  yearKpis,
} from "./scenario";

const horizon = { start: "2025-12", end: "2026-06" };
const closingMonth = "2026-02";

function line(id: string, values: Record<string, string>, overrides: Partial<MrrLine> = {}): MrrLine {
  return {
    id,
    scenarioId: "s1",
    client: `Client ${id}`,
    projectCode: `P-${id}`,
    product: "Licence",
    frequency: "Monthly",
    vatPercent: "20",
    origin: "manual",
    position: 0,
    values,
    ...overrides,
  };
}

const flat = (amount: string, from = "2025-12", to = "2026-06") => {
  const values: Record<string, string> = {};
  const months = ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
  for (const month of months) if (month >= from && month <= to) values[month] = amount;
  return values;
};

const lines = [
  line("a", flat("100.00")),
  line("b", { ...flat("50.00", "2025-12", "2026-01"), ...flat("80.00", "2026-02") }),
  line("c", flat("30.00", "2026-03")),
  line("d", flat("40.00", "2025-12", "2026-04")),
];
const ps: PsRow[] = [
  {
    id: "ps1",
    scenarioId: "s1",
    client: "Client a",
    projectCode: "PS-1",
    product: "Conseil",
    month: "2026-01",
    amount: "500.00",
    vatPercent: "20",
    source: "fact_revenue",
    sourceSheet: null,
    sourceCell: null,
  },
  {
    id: "ps2",
    scenarioId: "s1",
    client: "Client a",
    projectCode: "PS-1",
    product: "Conseil",
    month: "2026-04",
    amount: "250.00",
    vatPercent: "20",
    source: "manual",
    sourceSheet: null,
    sourceCell: null,
  },
];

describe("pont d'un scénario du module", () => {
  const computation = computeScenario(lines, horizon, closingMonth);

  it("utilise le premier mois de l'horizon comme ouverture", () => {
    const december = computation.monthly[0];
    expect(december.opening.eq(december.closing)).toBe(true);
    expect(december.newMrr.eq(0)).toBe(true);
    expect(fiscalYears(horizon)).toEqual([2026]);
  });

  it("agrège les mouvements et marque les mois réels", () => {
    const feb = computation.monthly.find((m) => m.month === "2026-02");
    expect(feb?.actual).toBe(true);
    expect(feb?.upsell.toNumber()).toBe(30);
    const mar = computation.monthly.find((m) => m.month === "2026-03");
    expect(mar?.actual).toBe(false);
    expect(mar?.newMrr.toNumber()).toBe(30);
    const may = computation.monthly.find((m) => m.month === "2026-05");
    expect(may?.churn.toNumber()).toBe(-40);
    expect(computation.monthly.every((m) => m.bridgeGap.eq(0) && m.identityGap.eq(0))).toBe(true);
  });

  it("calcule les KPI et revenus de l'exercice", () => {
    const kpis = yearKpis(computation, ps, 2026);
    expect(kpis.startMrr.toNumber()).toBe(190);
    expect(kpis.endMrr.toNumber()).toBe(210);
    expect(kpis.upsell.actual.toNumber()).toBe(30);
    expect(kpis.newMrr.forecast.toNumber()).toBe(30);
    expect(kpis.churn.total.toNumber()).toBe(-40);
    // Licensing = somme des MRR mensuels ; PS réels ≤ clôture puis prévision.
    expect(kpis.revenue.licensing.actual.toNumber()).toBe(190 + 220);
    expect(kpis.revenue.ps.actual.toNumber()).toBe(500);
    expect(kpis.revenue.ps.forecast.toNumber()).toBe(250);
  });

  it("ventile le pont annuel par client, somme = pont de l'exercice", () => {
    const kpis = yearKpis(computation, ps, 2026);
    const clients = clientBridges(computation, lines, 2026);
    const sum = (pick: (c: (typeof clients)[number]) => Dec) =>
      clients.reduce((acc, c) => acc.plus(pick(c)), ZERO);
    expect(sum((c) => c.opening).eq(kpis.startMrr)).toBe(true);
    expect(sum((c) => c.closing).eq(kpis.endMrr)).toBe(true);
    expect(sum((c) => c.newMrr).eq(kpis.newMrr.total)).toBe(true);
    expect(sum((c) => c.upsell).eq(kpis.upsell.total)).toBe(true);
    expect(sum((c) => c.churn).eq(kpis.churn.total)).toBe(true);
    // Trié par MRR de clôture décroissant ; chaque client reste équilibré.
    expect(clients.map((c) => c.client)).toEqual(["Client a", "Client b", "Client c", "Client d"]);
    for (const c of clients) {
      const bridge = c.opening
        .plus(c.newMrr)
        .plus(c.reactivation)
        .plus(c.upsell)
        .plus(c.downsell)
        .plus(c.churn);
      expect(bridge.eq(c.closing)).toBe(true);
    }
  });

  it("ignore les écarts compensés dans un code Carry-over (égal au tableau de bord)", () => {
    const offset = [
      line(
        "x1",
        { ...flat("100.00", "2025-12", "2026-03"), ...flat("150.00", "2026-04") },
        { client: "Client x", projectCode: "P-X", product: "Licence A" },
      ),
      line(
        "x2",
        { ...flat("100.00", "2025-12", "2026-03"), ...flat("50.00", "2026-04") },
        { client: "Client x", projectCode: "P-X", product: "Licence B" },
      ),
    ];
    const comp = computeScenario(offset, horizon, closingMonth);
    const kpis = yearKpis(comp, [], 2026);
    const [client] = clientBridges(comp, offset, 2026);
    expect(client.upsell.eq(kpis.upsell.total)).toBe(true);
    expect(client.downsell.eq(kpis.downsell.total)).toBe(true);
    expect(client.upsell.toNumber()).toBe(0);
    expect(client.opening.eq(client.closing)).toBe(true);
  });

  it("regroupe les lignes d'un même client (casse et accents ignorés)", () => {
    const twin = [
      line("a", flat("100.00"), { client: "Société Générale" }),
      line("b", flat("50.00"), { client: "SOCIETE  generale " }),
    ];
    const comp = computeScenario(twin, horizon, closingMonth);
    const clients = clientBridges(comp, twin, 2026);
    expect(clients).toHaveLength(1);
    expect(clients[0].lines).toBe(2);
    expect(clients[0].closing.toNumber()).toBe(150);
  });

  it("décompose le MRR en report + mouvements cumulés", () => {
    const series = breakdownSeries(computation, 2026);
    for (const point of series) {
      const sum = point.carryOver
        .plus(point.newMrr)
        .plus(point.upsell)
        .plus(point.downsell)
        .plus(point.churn);
      expect(sum.eq(point.closing)).toBe(true);
    }
    expect(carryOverLines(computation, lines, 2026)).toHaveLength(3);
  });
});

describe("éditions et verrou des mois réels", () => {
  const ctx: EditContext = { scenarioId: "s1", lines, horizon, closingMonth };

  it("refuse toute édition d'un mois réel", () => {
    expect(() =>
      planEdit(ctx, {
        kind: "movement",
        action: "cancel",
        type: "Upsell",
        lineId: "b",
        month: "2026-02",
        scope: "future",
      }),
    ).toThrow(/mois réel/);
  });

  it("ajoute un upsell prévisionnel avec aperçu du pont", () => {
    const plan = planEdit(ctx, {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: "a",
      month: "2026-04",
      amount: "25",
      scope: "future",
    });
    expect(plan.patch.values?.map((v) => [v.month, v.amount])).toEqual([
      ["2026-04", "125.00"],
      ["2026-05", "125.00"],
      ["2026-06", "125.00"],
    ]);
    const computation = computeScenario(lines, horizon, closingMonth);
    const preview = previewImpact(
      computation.monthly,
      lines,
      plan.afterLines,
      plan.changedLineIds,
      horizon,
      closingMonth,
    );
    expect(preview.rows.map((r) => r.month)).toEqual(["2026-04", "2026-05", "2026-06"]);
    expect(preview.rows[0].after.upsell.minus(preview.rows[0].before.upsell).toNumber()).toBe(25);
    expect(preview.yearEnds[0].after.minus(preview.yearEnds[0].before).toNumber()).toBe(25);
    expect(plan.summary).toContain("Upsell ajouté");
  });

  it("crée une ligne pour un New", () => {
    const plan = planEdit(ctx, {
      kind: "movement",
      action: "add",
      type: "New",
      lineId: null,
      newLine: {
        client: "Nouveau",
        projectCode: "SU-NEW",
        product: "SaaS",
        frequency: "Annual",
        vatPercent: "0",
      },
      month: "2026-05",
      amount: "60",
      scope: "future",
    });
    expect(plan.patch.lines?.create?.[0].client).toBe("Nouveau");
    expect(plan.patch.values?.every((v) => v.lineId === plan.patch.lines?.create?.[0].tempId)).toBe(true);
    expect(plan.afterLines).toHaveLength(5);
  });

  it("refuse un doublon d'identité et la suppression d'une ligne réelle", () => {
    expect(() =>
      planEdit(ctx, {
        kind: "movement",
        action: "add",
        type: "New",
        lineId: null,
        newLine: {
          client: "client a",
          projectCode: "p-a",
          product: "licence",
          frequency: "Monthly",
          vatPercent: null,
        },
        month: "2026-05",
        amount: "60",
        scope: "future",
      }),
    ).toThrow(MovementOperationError);
    expect(() => planEdit(ctx, { kind: "delete-line", lineId: "a" })).toThrow(/mois réels/);
    expect(planEdit(ctx, { kind: "delete-line", lineId: "c" }).patch.lines?.delete).toEqual(["c"]);
  });

  it("change un niveau de MRR sur un seul mois avec mouvement compensatoire", () => {
    const plan = planEdit(ctx, { kind: "level", lineId: "a", month: "2026-03", value: "90", scope: "month" });
    expect(plan.patch.values).toEqual([{ lineId: "a", month: "2026-03", amount: "90.00" }]);
    expect(plan.notes[0]).toContain("compensatoire");
  });
});

describe("contrôles et consolidation d'une version", () => {
  const data: VersionData = {
    version: {
      id: "v",
      mrrId: "m",
      number: 1,
      status: "DRAFT",
      label: null,
      revision: 1,
      parentVersionId: null,
      origin: "manual",
      note: null,
      actualsSource: "none",
      actualsSyncedAt: null,
      createdAt: "",
      createdBy: "",
      updatedAt: "",
      updatedBy: "",
      validatedAt: null,
      validatedBy: null,
    },
    closingMonth,
    horizon,
    scenarios: [{ id: "s1", code: "BC", label: "Board", position: 0 }],
    lines,
    ps,
  };

  it("valide une version cohérente", () => {
    expect(checkVersion(data).valid).toBe(true);
  });

  it("bloque doublons et double comptage PS ; le MRR négatif n'est qu'un avertissement", () => {
    const report = checkVersion({
      ...data,
      lines: [...lines, line("e", { "2026-04": "-5" }, { client: "Client a", projectCode: "P-a" })],
      ps: [...ps, { ...ps[0], id: "ps3", projectCode: "P-a", product: "Licence" }, { ...ps[1], id: "ps4" }],
    });
    const codes = report.blocking.map((c) => c.code);
    expect(codes).toEqual(expect.arrayContaining(["DUPLICATE_IDENTITY", "PS_MRR_OVERLAP", "PS_DUPLICATE"]));
    expect(codes).not.toContain("NEGATIVE_MRR");
    expect(report.controls.find((c) => c.code === "NEGATIVE_MRR")).toMatchObject({
      blocking: false,
      count: 1,
    });
    expect(report.valid).toBe(false);
  });

  it("un MRR négatif seul ne bloque pas ; confirmé comme avoir, l'avertissement disparaît", () => {
    const negativeLines = [
      ...lines,
      line("e", { "2026-04": "-5" }, { client: "Client e", projectCode: "P-e" }),
    ];
    const withNegative = { ...data, lines: negativeLines };
    const report = checkVersion(withNegative);
    expect(report.valid).toBe(true);
    expect(report.controls.find((c) => c.code === "NEGATIVE_MRR")?.count).toBe(1);
    const items = listNegatives(withNegative);
    expect(items).toHaveLength(1);
    const ack: NegativeAck = {
      id: "a1",
      scenarioCode: "BC",
      client: items[0].client,
      projectCode: items[0].projectCode,
      product: items[0].product,
      month: "2026-04",
      amount: "-5.00",
      note: null,
      confirmedBy: "a@b.c",
      confirmedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(
      checkVersion(withNegative, "fr", [ack]).controls.find((c) => c.code === "NEGATIVE_MRR")?.count,
    ).toBe(0);
    // Montant modifié : la confirmation est caduque.
    const changed = {
      ...data,
      lines: negativeLines.map((l) => (l.id === "e" ? { ...l, values: { "2026-04": "-6" } } : l)),
    };
    expect(listNegatives(changed, [ack])[0].ack).toBeNull();
  });

  it("consolide les revenus annuels", () => {
    const [row] = moduleConsolidation(data).filter((r) => r.year === 2026);
    expect(row.ps.toNumber()).toBe(750);
    expect(row.months).toBe(6);
  });
});

describe("MRR négatif : clients NBN et NBI", () => {
  const data = (client: string): Pick<VersionData, "scenarios" | "lines" | "closingMonth"> => ({
    closingMonth,
    scenarios: [{ id: "s1", code: "BC", label: "BC", position: 0 }],
    lines: [line("n", { "2026-04": "-50.00" }, { client })],
  });

  it("signale un MRR négatif d'un client ordinaire", () => {
    expect(listNegatives(data("Acme"))).toHaveLength(1);
  });

  it("ne signale jamais un MRR négatif d'un client NBN ou NBI (avoirs attendus)", () => {
    expect(listNegatives(data("NBN Co"))).toEqual([]);
    expect(listNegatives(data("nbi"))).toEqual([]);
  });
});
