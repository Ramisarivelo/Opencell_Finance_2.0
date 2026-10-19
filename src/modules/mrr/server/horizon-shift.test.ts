import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { inversePatch, planEdit } from "../engine/edit";
import type { MrrContent } from "../engine/model";
import { buildBillingSource } from "./billing-source";
import {
  applyPatch,
  createMrr,
  extendHorizon,
  listChanges,
  loadVersion,
  movementHistory,
  removeLastHorizonYear,
  validateVersion,
} from "./repository";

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
  scenarios: [
    { key: "BC", code: "BC", label: "Board - Forecast" },
    { key: "SF", code: "SF", label: "Sales - Funnel" },
  ],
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
      values: { ...flat("2026-03", "200.00"), "2027-12": "0" },
    },
    {
      scenarioKey: "SF",
      client: "Acme",
      projectCode: "LIC-001",
      product: "Licence",
      frequency: "Monthly",
      vatPercent: "20",
      origin: "fact_revenue",
      values: flat("2025-12", "1500.00"),
    },
  ],
  ps: [
    {
      scenarioKey: "BC",
      client: "Acme",
      projectCode: "PS-001",
      product: "Conseil",
      month: "2026-09",
      amount: "800.00",
      vatPercent: "20",
      source: "manual",
      sourceCell: null,
      sourceSheet: null,
    },
  ],
};

async function newDraft(db: Awaited<ReturnType<typeof createTestDb>>, closingMonth: string) {
  const created = await createMrr(db, {
    closingMonth,
    content: structuredClone(content),
    origin: "fact_revenue",
    actualsSource: "fact_revenue",
    actor,
    summary: "Test",
  });
  const data = await loadVersion(db, created.versionId);
  if (!data) throw new Error("Version absente");
  return data;
}

describe("décalage d'un mouvement : une écriture, annulable, dans l'historique", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    db = await createTestDb();
  });

  it("décale un Upsell de juin à août : un seul journal, annulation exacte, historique des deux mois", async () => {
    const draft = await newDraft(db, "2026-04");
    const scenario = draft.scenarios.find((s) => s.code === "BC");
    if (!scenario) throw new Error("scénario absent");
    const lines = draft.lines.filter((l) => l.scenarioId === scenario.id);
    const acme = lines.find((l) => l.projectCode === "LIC-001");
    if (!acme) throw new Error("ligne absente");
    const ctx = { scenarioId: scenario.id, lines, horizon: draft.horizon, closingMonth: draft.closingMonth };
    // Upsell +500 en juin 2026 (écriture 1).
    const add = planEdit(ctx, {
      kind: "movement",
      action: "add",
      type: "Upsell",
      lineId: acme.id,
      month: "2026-06",
      amount: "500",
      scope: "future",
    });
    const first = await applyPatch(db, {
      versionId: draft.version.id,
      revision: draft.version.revision,
      patch: add.patch,
      actor,
      kind: "mrr.edit",
      summary: add.summary,
      meta: { ...add.meta, scenarioCode: "BC" },
    });
    const afterAdd = await loadVersion(db, first.versionId);
    if (!afterAdd) throw new Error("absente");
    const linesAdd = afterAdd.lines.filter((l) => l.scenarioId === scenario.id);
    // Décalage de juin à août (écriture 2, unique).
    const shift = planEdit(
      { ...ctx, lines: linesAdd },
      {
        kind: "movement",
        action: "shift",
        type: "Upsell",
        lineId: acme.id,
        month: "2026-06",
        toMonth: "2026-08",
        scope: "future",
      },
    );
    const second = await applyPatch(db, {
      versionId: draft.version.id,
      revision: first.revision,
      patch: shift.patch,
      actor,
      kind: "mrr.edit",
      summary: shift.summary,
      meta: { ...shift.meta, scenarioCode: "BC" },
    });
    expect(second.revision).toBe(first.revision + 1);
    const shifted = await loadVersion(db, draft.version.id);
    const acmeShifted = shifted?.lines.find((l) => l.id === acme.id);
    expect(acmeShifted?.values["2026-06"]).toBe("1000.00");
    expect(acmeShifted?.values["2026-08"]).toBe("1500.00");
    expect(acmeShifted?.values["2027-12"]).toBe("1500.00");
    const changes = await listChanges(db, draft.version.mrrId);
    expect(changes.filter((c) => c.summary.startsWith("Décalage de l'Upsell de juin à août"))).toHaveLength(
      1,
    );
    // Historique : visible depuis le mois d'origine comme depuis le mois d'arrivée.
    const fromJune = await movementHistory(db, draft.version.mrrId, {
      month: "2026-06",
      projectCode: "LIC-001",
    });
    const fromAugust = await movementHistory(db, draft.version.mrrId, { month: "2026-08", type: "Upsell" });
    expect(fromJune.map((e) => e.meta?.action)).toContain("shift");
    expect(fromAugust.map((e) => e.meta?.action)).toEqual(["shift"]);
    expect(fromAugust[0].meta).toMatchObject({ month: "2026-06", toMonth: "2026-08", type: "Upsell" });
    // Annulation par le patch inverse : retour exact aux valeurs d'avant le décalage.
    const undo = inversePatch(linesAdd, shift.patch, second.ids);
    const undone = await applyPatch(db, {
      versionId: draft.version.id,
      revision: second.revision,
      patch: undo,
      actor,
      kind: "mrr.undo",
      summary: `Annulation — ${shift.summary}`,
      meta: {
        ...shift.meta,
        scenarioCode: "BC",
        kind: "undo",
        before: shift.meta.after ?? null,
        after: shift.meta.before ?? null,
      },
    });
    expect(undone.revision).toBe(second.revision + 1);
    const restored = (await loadVersion(db, draft.version.id))?.lines.find((l) => l.id === acme.id);
    expect(restored?.values).toEqual(linesAdd.find((l) => l.id === acme.id)?.values);
    const history = await movementHistory(db, draft.version.mrrId, { month: "2026-08" });
    expect(history.map((e) => e.kind)).toEqual(["mrr.undo", "mrr.edit"]);
  });
});

describe("année budgétaire future en base", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    db = await createTestDb();
  });

  it("ajoute 2028 puis 2030 : report de décembre sur tous les scénarios, PS inchangés, journal explicite", async () => {
    const draft = await newDraft(db, "2026-04");
    const lineIds = draft.lines.map((l) => l.id).sort();
    const added = await extendHorizon(db, {
      versionId: draft.version.id,
      revision: draft.version.revision,
      targetYear: 2028,
      actor,
    });
    expect(added.addedYears).toEqual([2028]);
    const after = await loadVersion(db, draft.version.id);
    expect(after?.horizon.end).toBe("2028-12");
    expect(after?.lines.map((l) => l.id).sort()).toEqual(lineIds);
    const acmeBc = after?.lines.find(
      (l) => l.scenarioId === draft.scenarios[0].id && l.projectCode === "LIC-001",
    );
    const acmeSf = after?.lines.find((l) => l.scenarioId === draft.scenarios[1].id);
    for (const month of ["2028-01", "2028-07", "2028-12"]) {
      expect(acmeBc?.values[month]).toBe("1000.00");
      expect(acmeSf?.values[month]).toBe("1500.00");
    }
    // Globex termine 2027 à 0 : reste à 0.
    const globex = after?.lines.find((l) => l.projectCode === "LIC-002");
    expect(globex?.values["2028-05"]).toBeUndefined();
    expect(after?.ps).toHaveLength(1);
    expect(after?.version.revision).toBe(added.revision);
    const jump = await extendHorizon(db, {
      versionId: draft.version.id,
      revision: added.revision,
      targetYear: 2030,
      actor,
    });
    expect(jump.addedYears).toEqual([2029, 2030]);
    const summaries = (await listChanges(db, draft.version.mrrId)).map((c) => c.summary);
    expect(summaries).toContain("Ajout de l'année 2028 (report de décembre 2027)");
    expect(summaries).toContain("Ajout des années 2029 à 2030 (report de décembre 2028)");
    // Le pont de facturation couvre tout l'horizon sans erreur.
    await validateVersion(db, { versionId: draft.version.id, revision: jump.revision, actor });
    const longer = await loadVersion(db, draft.version.id);
    if (!longer) throw new Error("absente");
    const billing = buildBillingSource(longer);
    expect(billing.records.some((r) => r.period.startsWith("2030-12"))).toBe(true);
  });

  it("refuse une révision périmée et une version validée ; retire l'année intacte, refuse une année modifiée", async () => {
    const draft = await newDraft(db, "2026-04");
    await expect(
      extendHorizon(db, { versionId: draft.version.id, revision: 99, targetYear: 2028, actor }),
    ).rejects.toThrow("entre-temps");
    const added = await extendHorizon(db, {
      versionId: draft.version.id,
      revision: draft.version.revision,
      targetYear: 2029,
      actor,
    });
    const removed = await removeLastHorizonYear(db, {
      versionId: draft.version.id,
      revision: added.revision,
      actor,
    });
    expect(removed.year).toBe(2029);
    const mid = await loadVersion(db, draft.version.id);
    expect(mid?.horizon.end).toBe("2028-12");
    expect(mid?.lines.every((l) => Object.keys(l.values).every((m) => m <= "2028-12"))).toBe(true);
    // Une modification dans 2028 empêche le retrait.
    const acme = mid?.lines.find(
      (l) => l.projectCode === "LIC-001" && l.scenarioId === draft.scenarios[0].id,
    );
    if (!mid || !acme) throw new Error("absente");
    const edited = await applyPatch(db, {
      versionId: draft.version.id,
      revision: mid.version.revision,
      patch: { values: [{ lineId: acme.id, month: "2028-03", amount: "1100" }] },
      actor,
      kind: "test",
      summary: "Modification 2028",
    });
    await expect(
      removeLastHorizonYear(db, { versionId: draft.version.id, revision: edited.revision, actor }),
    ).rejects.toThrow(/a été modifiée/);
    // Version validée : lecture seule pour l'horizon.
    const validated = await validateVersion(db, {
      versionId: draft.version.id,
      revision: edited.revision,
      actor,
    });
    await expect(
      extendHorizon(db, { versionId: validated.id, revision: validated.revision, targetYear: 2029, actor }),
    ).rejects.toThrow(/figée/);
  });

  it("une valeur dans une année ajoutée est éditable (jamais un mois réel)", async () => {
    const draft = await newDraft(db, "2026-04");
    const added = await extendHorizon(db, {
      versionId: draft.version.id,
      revision: draft.version.revision,
      targetYear: 2028,
      actor,
    });
    const data = await loadVersion(db, draft.version.id);
    const scenario = data?.scenarios[0];
    if (!data || !scenario) throw new Error("absente");
    const lines = data.lines.filter((l) => l.scenarioId === scenario.id);
    const plan = planEdit(
      { scenarioId: scenario.id, lines, horizon: data.horizon, closingMonth: data.closingMonth },
      {
        kind: "movement",
        action: "add",
        type: "Upsell",
        lineId: lines[0].id,
        month: "2028-06",
        amount: "250",
        scope: "future",
      },
    );
    await applyPatch(db, {
      versionId: draft.version.id,
      revision: added.revision,
      patch: plan.patch,
      actor,
      kind: "mrr.edit",
      summary: plan.summary,
    });
    const final = await loadVersion(db, draft.version.id);
    expect(final?.lines.find((l) => l.id === lines[0].id)?.values["2028-12"]).toBe("1250.00");
  });
});
