import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { editSummary, inversePatch, planEdit } from "../engine/edit";
import type { MrrContent } from "../engine/model";
import { journalText } from "../journal-text";
import { applyPatch, createMrr, listChanges, loadVersion, movementHistory } from "./repository";

const actor = "test@example.test";
const months = [
  "2025-12",
  ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`),
  ...Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, "0")}`),
];
const flat = (from: string, amount: string) =>
  Object.fromEntries(months.filter((m) => m >= from).map((m) => [m, amount]));

const content: MrrContent = {
  horizon: { start: "2025-12", end: "2027-12" },
  scenarios: [{ key: "BC", code: "BC", label: "Board - Forecast" }],
  lines: [
    {
      scenarioKey: "BC",
      client: "Acme",
      projectCode: "LIC-001",
      product: "Licence",
      frequency: "Monthly",
      vatPercent: "20",
      origin: "fact_revenue",
      values: flat("2025-12", "1000.00"),
    },
    {
      scenarioKey: "BC",
      client: "Globex",
      projectCode: "LIC-002",
      product: "Hosting",
      frequency: "Monthly",
      vatPercent: "20",
      origin: "fact_revenue",
      values: flat("2026-12", "100.00"),
    },
  ],
  ps: [],
};

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

async function setup(db: TestDb) {
  const created = await createMrr(db, {
    closingMonth: "2026-04",
    content: structuredClone(content),
    origin: "fact_revenue",
    actualsSource: "fact_revenue",
    actor,
    summary: "Test",
  });
  const data = await loadVersion(db, created.versionId);
  if (!data) throw new Error("Version absente");
  const scenario = data.scenarios[0];
  return { data, scenario };
}

/** Planifie puis applique une édition ; renvoie le plan, le résultat et les lignes d'avant. */
async function edit(
  db: TestDb,
  versionId: string,
  scenarioId: string,
  request: Parameters<typeof planEdit>[1],
  lang: "en" | "fr" = "fr",
) {
  const data = await loadVersion(db, versionId);
  if (!data) throw new Error("absente");
  const lines = data.lines.filter((l) => l.scenarioId === scenarioId);
  const plan = planEdit(
    { scenarioId, lines, horizon: data.horizon, closingMonth: data.closingMonth, lang },
    request,
  );
  const result = await applyPatch(db, {
    versionId,
    revision: data.version.revision,
    patch: plan.patch,
    actor,
    kind: "mrr.edit",
    summary: editSummary(plan.meta, "fr"),
    meta: { ...plan.meta, scenarioCode: "BC" },
  });
  return { plan, result, lines };
}

describe("décalage + montant en une seule édition (base)", () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb();
  });

  it("une écriture, un journal, historique des deux mois, annulation exacte, texte EN/FR", async () => {
    const { data, scenario } = await setup(db);
    const acme = data.lines.find((l) => l.projectCode === "LIC-001");
    if (!acme) throw new Error("ligne absente");
    const base = { kind: "movement", lineId: acme.id, scope: "future" } as const;
    await edit(db, data.version.id, scenario.id, {
      ...base,
      action: "add",
      type: "Upsell",
      month: "2026-06",
      amount: "1000",
    });
    const revisionBefore = (await loadVersion(db, data.version.id))?.version.revision ?? 0;
    const { plan, result, lines } = await edit(db, data.version.id, scenario.id, {
      ...base,
      action: "shift",
      type: "Upsell",
      month: "2026-06",
      toMonth: "2026-08",
      amount: "1500",
    });
    // Une seule révision pour le décalage et le montant.
    expect(result.revision).toBe(revisionBefore + 1);
    const after = (await loadVersion(db, data.version.id))?.lines.find((l) => l.id === acme.id);
    expect(after?.values["2026-06"]).toBe("1000.00");
    expect(after?.values["2026-07"]).toBe("1000.00");
    expect(after?.values["2026-08"]).toBe("2500.00");
    expect(after?.values["2027-12"]).toBe("2500.00");

    // Journal : une seule entrée de décalage, avec montant avant → après, rendue dans les deux langues.
    const changes = await listChanges(db, data.version.mrrId);
    const shiftEntries = changes.filter((c) => c.summary.startsWith("Décalage"));
    expect(shiftEntries).toHaveLength(1);
    expect(shiftEntries[0].summary).toMatch(/de juin à août 2026 et montant \+1\s000\s€ → \+1\s500\s€/);
    const entry = {
      kind: "mrr.edit",
      summary: shiftEntries[0].summary,
      meta: { ...plan.meta, scenarioCode: "BC" },
    };
    expect(journalText(entry, "en")).toMatch(
      /^Shift of the Upsell from June to August 2026 and amount \+€1,000 → \+€1,500/,
    );
    expect(journalText(entry, "fr")).toMatch(/^Décalage de l'Upsell de juin à août 2026 et montant/);

    // Historique : visible sous le mois d'origine et sous le mois d'arrivée, avec avant / après.
    const fromJune = await movementHistory(db, data.version.mrrId, { month: "2026-06", type: "Upsell" });
    const fromAugust = await movementHistory(db, data.version.mrrId, { month: "2026-08", type: "Upsell" });
    expect(fromJune.map((e) => e.meta?.action)).toContain("shift");
    expect(fromAugust).toHaveLength(1);
    expect(fromAugust[0].meta).toMatchObject({
      action: "shift",
      month: "2026-06",
      toMonth: "2026-08",
      before: "1000.00",
      after: "1500.00",
    });

    // Annulation : retour exact aux valeurs d'avant l'édition, une écriture de plus.
    const undo = inversePatch(lines, plan.patch, result.ids);
    const undoMeta = {
      ...plan.meta,
      scenarioCode: "BC",
      kind: "undo" as const,
      undoOf: "movement" as const,
      before: plan.meta.after ?? null,
      after: plan.meta.before ?? null,
    };
    const undone = await applyPatch(db, {
      versionId: data.version.id,
      revision: result.revision,
      patch: undo,
      actor,
      kind: "mrr.undo",
      summary: editSummary(undoMeta, "fr"),
      meta: undoMeta,
    });
    expect(undone.revision).toBe(result.revision + 1);
    const restored = (await loadVersion(db, data.version.id))?.lines.find((l) => l.id === acme.id);
    expect(restored?.values).toEqual(lines.find((l) => l.id === acme.id)?.values);
    const history = await movementHistory(db, data.version.mrrId, { month: "2026-08" });
    expect(history.map((e) => e.kind)).toEqual(["mrr.undo", "mrr.edit"]);
    expect(editSummary(undoMeta, "en")).toMatch(/^Undo — Shift of the Upsell from June to August 2026/);
  });

  it("collision au mois d'arrivée et passage de l'année de création, avec le nouveau montant", async () => {
    const { data, scenario } = await setup(db);
    const acme = data.lines.find((l) => l.projectCode === "LIC-001");
    const late = data.lines.find((l) => l.projectCode === "LIC-002");
    if (!acme || !late) throw new Error("ligne absente");
    const add = (lineId: string, month: string, amount: string, type: "Upsell" | "New") =>
      edit(db, data.version.id, scenario.id, {
        kind: "movement",
        lineId,
        action: "add",
        type,
        month,
        amount,
        scope: "future",
      });
    await add(acme.id, "2026-06", "500", "Upsell");
    await add(acme.id, "2026-08", "300", "Upsell");
    const collision = await edit(db, data.version.id, scenario.id, {
      kind: "movement",
      lineId: acme.id,
      action: "shift",
      type: "Upsell",
      month: "2026-06",
      toMonth: "2026-08",
      amount: "700",
      scope: "future",
    });
    expect(collision.plan.notes.join(" ")).toContain("comporte déjà un mouvement");
    expect(collision.plan.notes.join(" ")).toContain("+1");
    // LIC-002 est créé en décembre 2026 : le décaler en 2027 avec un autre montant change l'année de création.
    await add(late.id, "2027-02", "50", "Upsell");
    const crossing = await edit(
      db,
      data.version.id,
      scenario.id,
      {
        kind: "movement",
        lineId: late.id,
        action: "shift",
        type: "New",
        month: "2026-12",
        toMonth: "2027-01",
        amount: "120",
        scope: "future",
      },
      "en",
    );
    expect(crossing.plan.notes.join(" ")).toContain("the creation year changes from 2026 to 2027");
    const out = (await loadVersion(db, data.version.id))?.lines.find((l) => l.id === late.id);
    expect(out?.values["2026-12"]).toBeUndefined();
    expect(out?.values["2027-01"]).toBe("120.00");
  });
});
