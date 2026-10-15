import { describe, expect, it } from "vitest";
import { D } from "@/lib/core/money";
import { classifyDax, classifySeries } from "./codes";
import type { MrrLine } from "./model";
import { computeScenario } from "./scenario";

const horizon = { start: "2025-12", end: "2027-12" };
const months = (() => {
  const out: string[] = [];
  for (let y = 2025; y <= 2027; y++)
    for (let m = 1; m <= 12; m++) {
      const month = `${y}-${String(m).padStart(2, "0")}`;
      if (month >= horizon.start && month <= horizon.end) out.push(month);
    }
  return out;
})();

let n = 0;
function line(
  projectCode: string,
  product: string,
  values: Record<string, number>,
  scenarioId = "s1",
  client = "Client",
): MrrLine {
  n += 1;
  return {
    id: `l${n}`,
    scenarioId,
    client,
    projectCode,
    product,
    frequency: "Monthly",
    vatPercent: "20",
    origin: "manual",
    position: n,
    values: Object.fromEntries(Object.entries(values).map(([m, v]) => [m, v.toFixed(2)])),
  };
}

/** Valeurs plates par morceaux : [[mois de début, montant], …] jusqu'à la fin de l'horizon. */
function steps(...parts: [string, number][]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const month of months) {
    let current = 0;
    for (const [from, amount] of parts) if (month >= from) current = amount;
    if (current) out[month] = current;
  }
  return out;
}

const d = (value: number | string) => new D(value);

describe("classification DAX par ligne (code × mois)", () => {
  const cases: {
    name: string;
    mrr: number;
    prev: number;
    period: string;
    first: string | null;
    expected: string;
  }[] = [
    {
      name: "année de création, hausse",
      mrr: 150,
      prev: 100,
      period: "2026-06",
      first: "2026-03",
      expected: "New",
    },
    {
      name: "année de création, baisse (reste actif)",
      mrr: 80,
      prev: 100,
      period: "2026-06",
      first: "2026-03",
      expected: "New",
    },
    {
      name: "année de création, stable",
      mrr: 100,
      prev: 100,
      period: "2026-06",
      first: "2026-03",
      expected: "New",
    },
    {
      name: "année de création, arrêt",
      mrr: 0,
      prev: 100,
      period: "2026-06",
      first: "2026-03",
      expected: "Churn",
    },
    {
      name: "année de création, reprise après arrêt",
      mrr: 100,
      prev: 0,
      period: "2026-09",
      first: "2026-03",
      expected: "New",
    },
    {
      name: "après la création, reprise",
      mrr: 100,
      prev: 0,
      period: "2027-02",
      first: "2026-03",
      expected: "Reactivation",
    },
    {
      name: "après la création, hausse",
      mrr: 150,
      prev: 100,
      period: "2027-02",
      first: "2026-03",
      expected: "Upsell",
    },
    {
      name: "après la création, baisse",
      mrr: 50,
      prev: 100,
      period: "2027-02",
      first: "2026-03",
      expected: "Downsell",
    },
    {
      name: "après la création, stable",
      mrr: 100,
      prev: 100,
      period: "2027-02",
      first: "2026-03",
      expected: "Carry-over",
    },
    {
      name: "après la création, arrêt",
      mrr: 0,
      prev: 100,
      period: "2027-02",
      first: "2026-03",
      expected: "Churn",
    },
    { name: "inactif", mrr: 0, prev: 0, period: "2027-02", first: "2026-03", expected: "No MRR" },
    {
      name: "1re année, inactif avant création",
      mrr: 0,
      prev: 0,
      period: "2026-01",
      first: "2026-03",
      expected: "No MRR",
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(classifyDax({ mrr: d(c.mrr), prev: d(c.prev), period: c.period, firstPeriod: c.first })).toBe(
        c.expected,
      );
    });
  }
});

describe("pont par code projet", () => {
  it("exemple documenté : tout changement de l'année de création est New (signé)", () => {
    const l = line("P-1", "A", steps(["2026-03", 100], ["2026-06", 150], ["2026-10", 120]));
    const comp = computeScenario([l], horizon, "2026-02");
    const amount = (month: string) => comp.monthly.find((b) => b.month === month);
    expect(amount("2026-03")?.newMrr.toFixed(2)).toBe("100.00");
    expect(amount("2026-06")?.newMrr.toFixed(2)).toBe("50.00");
    expect(amount("2026-10")?.newMrr.toFixed(2)).toBe("-30.00");
    expect(amount("2026-10")?.downsell.toFixed(2)).toBe("0.00");
    // Année suivante : règle Upsell / Downsell.
    const l2 = line("P-2", "A", steps(["2026-03", 100], ["2027-03", 150], ["2027-06", 120]));
    const c2 = computeScenario([l2], horizon, "2026-02");
    expect(c2.monthly.find((b) => b.month === "2027-03")?.upsell.toFixed(2)).toBe("50.00");
    expect(c2.monthly.find((b) => b.month === "2027-06")?.downsell.toFixed(2)).toBe("-30.00");
  });

  it("arrêt puis reprise la même année : Churn puis New ; l'année suivante : Reactivation", () => {
    const l = line(
      "P-1",
      "A",
      steps(["2026-02", 100], ["2026-05", 0], ["2026-08", 100], ["2027-02", 0], ["2027-05", 100]),
    );
    const comp = computeScenario([l], horizon, "2026-01");
    const get = (month: string) => comp.monthly.find((b) => b.month === month);
    expect(get("2026-05")?.churn.toFixed(2)).toBe("-100.00");
    expect(get("2026-08")?.newMrr.toFixed(2)).toBe("100.00");
    expect(get("2027-02")?.churn.toFixed(2)).toBe("-100.00");
    expect(get("2027-05")?.reactivation.toFixed(2)).toBe("100.00");
    expect(get("2027-05")?.newMrr.toFixed(2)).toBe("0.00");
  });

  it("un code actif à l'ouverture n'est jamais New dans l'horizon", () => {
    const l = line("P-1", "A", steps(["2025-12", 100], ["2026-04", 130]));
    const comp = computeScenario([l], horizon, "2026-01");
    expect(comp.monthly.every((b) => b.newMrr.eq(0))).toBe(true);
    expect(comp.monthly.find((b) => b.month === "2026-04")?.upsell.toFixed(2)).toBe("30.00");
  });

  it("un nouveau produit sur un code déjà actif est un Upsell (11 400 / 13 000 : tout en Upsell)", () => {
    // Code actif depuis l'ouverture ; en 2026-11 : un produit existant monte de 13 000 et un nouveau
    // produit arrive à 11 400. L'ancienne règle par série comptait 11 400 en New ; la règle DAX au
    // niveau du code donne 24 400 d'Upsell.
    const base = line("P-1", "Support", steps(["2025-12", 50000], ["2026-11", 63000]));
    const added = line("P-1", "Nouveau module", steps(["2026-11", 11400]));
    const comp = computeScenario([base, added], horizon, "2026-08");
    const nov = comp.monthly.find((b) => b.month === "2026-11");
    expect(nov?.newMrr.toFixed(2)).toBe("0.00");
    expect(nov?.upsell.toFixed(2)).toBe("24400.00");
    const movement = comp.movements.find((m) => m.month === "2026-11");
    expect(movement?.type).toBe("Upsell");
    expect(movement?.amount.toFixed(2)).toBe("24400.00");
    // Détail par sous-catégorie : la somme des écarts égale le mouvement du code.
    const sum = movement?.bySubCategory.reduce((acc, s) => acc.plus(s.delta), d(0));
    expect(sum?.toFixed(2)).toBe("24400.00");
    expect(movement?.bySubCategory.map((s) => [s.product, s.delta.toFixed(2)]).sort()).toEqual([
      ["Nouveau module", "11400.00"],
      ["Support", "13000.00"],
    ]);
  });

  it("deux produits qui se compensent dans un code : aucun mouvement", () => {
    const a = line("P-1", "A", steps(["2025-12", 100], ["2026-04", 150]));
    const b = line("P-1", "B", steps(["2025-12", 100], ["2026-04", 50]));
    const comp = computeScenario([a, b], horizon, "2026-01");
    expect(comp.movements.filter((m) => m.month === "2026-04")).toEqual([]);
    const apr = comp.monthly.find((x) => x.month === "2026-04");
    expect(apr?.upsell.toFixed(2)).toBe("0.00");
    // Chaque ligne reste équilibrée (rangée en Upsell / Downsell hors mouvement).
    const rows = comp.lineRows.get(a.id) ?? [];
    const r = rows.find((x) => x.period === "2026-04");
    expect(r?.type).toBe("Carry-over");
    expect(r?.upsell.toFixed(2)).toBe("50.00");
  });

  it("signes mixtes dans un mouvement : catégorie du code, écarts signés par sous-catégorie", () => {
    const a = line("P-1", "A", steps(["2025-12", 100], ["2026-04", 180]));
    const b = line("P-1", "B", steps(["2025-12", 100], ["2026-04", 80]));
    const comp = computeScenario([a, b], horizon, "2026-01");
    const move = comp.movements.find((m) => m.month === "2026-04");
    expect(move?.type).toBe("Upsell");
    expect(move?.amount.toFixed(2)).toBe("60.00");
    expect(move?.bySubCategory.map((s) => s.delta.toFixed(2)).sort()).toEqual(["-20.00", "80.00"]);
  });

  it("l'identité du pont est exacte chaque mois : ouverture + mouvements = clôture", () => {
    const lines = [
      line("P-1", "A", steps(["2026-03", 100], ["2026-06", 150], ["2027-02", 90])),
      line("P-1", "B", steps(["2026-05", 40], ["2027-03", 0], ["2027-08", 40])),
      line("P-2", "A", steps(["2025-12", 500], ["2026-07", 0], ["2027-01", 300])),
      line("P-3", "A", steps(["2026-10", 70], ["2027-10", 10])),
    ];
    const comp = computeScenario(lines, horizon, "2026-08");
    for (const bridge of comp.monthly) {
      const total = bridge.opening
        .plus(bridge.newMrr)
        .plus(bridge.reactivation)
        .plus(bridge.upsell)
        .plus(bridge.downsell)
        .plus(bridge.churn);
      expect(total.toFixed(2), bridge.month).toBe(bridge.closing.toFixed(2));
      expect(bridge.bridgeGap.eq(0)).toBe(true);
      expect(bridge.identityGap.eq(0)).toBe(true);
      // Histogramme : report + New + Reactivation + Upsell = clôture.
      expect(
        bridge.carryOver.plus(bridge.newMrr).plus(bridge.reactivation).plus(bridge.upsell).toFixed(2),
      ).toBe(bridge.closing.toFixed(2));
    }
    // Ouverture d'un mois = clôture du précédent.
    comp.monthly.slice(1).forEach((b, i) => {
      expect(b.opening.toFixed(2)).toBe(comp.monthly[i].closing.toFixed(2));
    });
  });

  it("chaque ligne reste équilibrée en disposition facturation (Opening + rôles = Closing)", async () => {
    const { billingRoles } = await import("./scenario");
    const lines = [
      line("P-1", "A", steps(["2026-03", 100], ["2026-06", 60])),
      line("P-1", "B", steps(["2026-03", 10], ["2026-06", 90])),
      line("P-2", "A", steps(["2025-12", 100], ["2026-05", 0], ["2027-03", 100])),
    ];
    const comp = computeScenario(lines, horizon, "2026-01");
    for (const rows of comp.lineRows.values()) {
      for (const row of rows) {
        const roles = billingRoles(row);
        expect(
          row.previousMrr
            .plus(roles.churn)
            .plus(roles.downsell)
            .plus(roles.upsell)
            .plus(roles.newMrr)
            .toFixed(2),
        ).toBe(row.mrr.toFixed(2));
        expect(roles.newMrr.gte(0) && roles.upsell.gte(0)).toBe(true);
        expect(roles.churn.lte(0) && roles.downsell.lte(0)).toBe(true);
      }
    }
  });

  it("classifySeries : premier mois = ouverture sans mouvement", () => {
    const s = classifySeries([d(100), d(100), d(0)], ["2025-12", "2026-01", "2026-02"]);
    expect(s.types).toEqual(["Carry-over", "Carry-over", "Churn"]);
  });
});
