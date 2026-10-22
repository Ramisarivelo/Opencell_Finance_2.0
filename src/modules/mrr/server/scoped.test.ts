import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import type { EditRequest } from "../engine/edit";
import type { MrrContent } from "../engine/model";
import { applyPatch, createMrr, listChanges, loadVersion } from "./repository";
import { applyPsGrid, applyScopedEdit } from "./scoped";

const actor = "test@example.test";
const months = [
  "2025-12",
  ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`),
  ...Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, "0")}`),
];
const flat = (from: string, amount: string) =>
  Object.fromEntries(months.filter((m) => m >= from).map((m) => [m, amount]));

const line = (scenarioKey: string, client: string, projectCode: string, amount: string) => ({
  scenarioKey,
  client,
  projectCode,
  product: "Licence",
  frequency: "Monthly" as const,
  vatPercent: "20" as const,
  origin: "fact_revenue" as const,
  values: flat("2025-12", amount),
});

const content: MrrContent = {
  horizon: { start: "2025-12", end: "2027-12" },
  scenarios: [
    { key: "BC", code: "BC", label: "Board - Forecast" },
    { key: "SF", code: "SF", label: "Sales Forecast" },
  ],
  lines: [
    line("BC", "Acme", "LIC-001", "1000.00"),
    line("BC", "Delta", "LIC-009", "200.00"),
    line("SF", "Acme", "LIC-001", "1000.00"),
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
  const bc = data.scenarios.find((s) => s.code === "BC");
  const sf = data.scenarios.find((s) => s.code === "SF");
  if (!bc || !sf) throw new Error("Scénarios absents");
  return { versionId: created.versionId, bc, sf };
}

const levelAcme = (lineId: string, value: string): EditRequest => ({
  kind: "level",
  lineId,
  month: "2026-08",
  value,
  scope: "future",
  endMonth: null,
});

describe("modification appliquée à plusieurs scénarios", () => {
  let db: TestDb;
  beforeEach(async () => {
    db = await createTestDb();
  });

  async function bcLine(versionId: string, scenarioId: string, client: string) {
    const data = await loadVersion(db, versionId);
    const found = data?.lines.find((l) => l.scenarioId === scenarioId && l.client === client);
    if (!found) throw new Error(`Ligne ${client} absente`);
    return found;
  }

  it("applique le niveau de MRR aux deux scénarios, une entrée de journal chacun", async () => {
    const { versionId, bc, sf } = await setup(db);
    const acme = await bcLine(versionId, bc.id, "Acme");
    const before = (await loadVersion(db, versionId))?.version.revision ?? 0;
    const outcome = await applyScopedEdit(db, {
      versionId,
      revision: before,
      sourceScenarioId: bc.id,
      targetScenarioIds: [bc.id, sf.id],
      request: levelAcme(acme.id, "1500"),
      actor,
      lang: "fr",
    });
    expect(outcome.applied).toEqual(["BC", "SF"]);
    expect(outcome.skipped).toEqual([]);
    const after = await loadVersion(db, versionId);
    for (const scenario of [bc, sf]) {
      const l = after?.lines.find((x) => x.scenarioId === scenario.id && x.client === "Acme");
      expect(l?.values["2026-07"]).toBe("1000.00");
      expect(l?.values["2026-08"]).toBe("1500.00");
      expect(l?.values["2027-12"]).toBe("1500.00");
    }
    expect(after?.version.revision).toBe(before + 2);
    const journal = (await listChanges(db, after?.version.mrrId ?? "")).filter((c) => c.kind === "mrr.edit");
    expect(journal).toHaveLength(2);
    expect(outcome.meta).toBeNull();
  });

  it("l'annulation fusionnée rétablit les deux scénarios", async () => {
    const { versionId, bc, sf } = await setup(db);
    const acme = await bcLine(versionId, bc.id, "Acme");
    const revision = (await loadVersion(db, versionId))?.version.revision ?? 0;
    const outcome = await applyScopedEdit(db, {
      versionId,
      revision,
      sourceScenarioId: bc.id,
      targetScenarioIds: [bc.id, sf.id],
      request: levelAcme(acme.id, "1500"),
      actor,
      lang: "fr",
    });
    await applyPatch(db, {
      versionId,
      revision: outcome.revision,
      patch: outcome.undoPatch,
      actor,
      kind: "mrr.undo",
      summary: "Annulation",
    });
    const after = await loadVersion(db, versionId);
    for (const scenario of [bc, sf]) {
      const l = after?.lines.find((x) => x.scenarioId === scenario.id && x.client === "Acme");
      expect(l?.values["2026-08"]).toBe("1000.00");
    }
  });

  it("un scénario sans la ligne est ignoré et signalé pour une modification d'attributs", async () => {
    const { versionId, bc, sf } = await setup(db);
    const delta = await bcLine(versionId, bc.id, "Delta");
    const revision = (await loadVersion(db, versionId))?.version.revision ?? 0;
    const outcome = await applyScopedEdit(db, {
      versionId,
      revision,
      sourceScenarioId: bc.id,
      targetScenarioIds: [bc.id, sf.id],
      request: { kind: "attributes", lineId: delta.id, update: { frequency: "Quarterly" } },
      actor,
      lang: "fr",
    });
    expect(outcome.applied).toEqual(["BC"]);
    expect(outcome.skipped.map((s) => s.scenario)).toEqual(["SF"]);
    expect((await bcLine(versionId, bc.id, "Delta")).frequency).toBe("Quarterly");
  });

  it("le niveau de MRR crée la ligne manquante dans l'autre scénario", async () => {
    const { versionId, bc, sf } = await setup(db);
    const delta = await bcLine(versionId, bc.id, "Delta");
    const revision = (await loadVersion(db, versionId))?.version.revision ?? 0;
    const outcome = await applyScopedEdit(db, {
      versionId,
      revision,
      sourceScenarioId: bc.id,
      targetScenarioIds: [bc.id, sf.id],
      request: levelAcme(delta.id, "300"),
      actor,
      lang: "fr",
    });
    expect(outcome.applied).toEqual(["BC", "SF"]);
    const created = await bcLine(versionId, sf.id, "Delta");
    expect(created.projectCode).toBe("LIC-009");
    expect(created.values["2026-08"]).toBe("300.00");
  });

  it("n'écrit rien quand aucun scénario cible ne peut recevoir la modification", async () => {
    const { versionId, bc, sf } = await setup(db);
    const delta = await bcLine(versionId, bc.id, "Delta");
    const revision = (await loadVersion(db, versionId))?.version.revision ?? 0;
    await expect(
      applyScopedEdit(db, {
        versionId,
        revision,
        sourceScenarioId: bc.id,
        targetScenarioIds: [sf.id],
        request: { kind: "delete-line", lineId: delta.id },
        actor,
        lang: "fr",
      }),
    ).rejects.toThrow(/SF/);
    expect((await loadVersion(db, versionId))?.version.revision).toBe(revision);
  });

  it("un scénario cible hors de la version est refusé", async () => {
    const { versionId, bc } = await setup(db);
    const acme = await bcLine(versionId, bc.id, "Acme");
    await expect(
      applyScopedEdit(db, {
        versionId,
        revision: 1,
        sourceScenarioId: bc.id,
        targetScenarioIds: ["00000000-0000-4000-8000-000000000000"],
        request: levelAcme(acme.id, "1500"),
        actor,
        lang: "fr",
      }),
    ).rejects.toThrow();
  });
});

describe("Professional Services en grille", () => {
  let db: TestDb;
  beforeEach(async () => {
    db = await createTestDb();
  });

  const identity = {
    client: "Acme",
    projectCode: "LIC-001",
    projectName: null,
    product: "Advanced Support",
    vatPercent: "20" as const,
  };
  const key = { client: "Acme", projectCode: "LIC-001", product: "Advanced Support" };

  async function save(
    versionId: string,
    targets: string[],
    request: Parameters<typeof applyPsGrid>[1]["request"],
  ) {
    const revision = (await loadVersion(db, versionId))?.version.revision ?? 0;
    return applyPsGrid(db, { versionId, revision, targetScenarioIds: targets, request, actor, lang: "fr" });
  }

  it("crée une ligne sur trois mois dans deux scénarios", async () => {
    const { versionId, bc, sf } = await setup(db);
    const outcome = await save(versionId, [bc.id, sf.id], {
      mode: "save",
      original: null,
      identity,
      cells: ["2026-08", "2026-09", "2026-10"].map((month) => ({ month, amount: "5000" })),
    });
    expect(outcome.applied).toEqual(["BC", "SF"]);
    const data = await loadVersion(db, versionId);
    expect(data?.ps).toHaveLength(6);
    expect(
      data?.ps
        .filter((p) => p.scenarioId === sf.id)
        .map((p) => p.month)
        .sort(),
    ).toEqual(["2026-08", "2026-09", "2026-10"]);
    expect(data?.ps.every((p) => p.amount === "5000.00" && p.source === "manual")).toBe(true);
  });

  it("modifie un montant, vide une cellule et ne touche que les scénarios choisis", async () => {
    const { versionId, bc, sf } = await setup(db);
    await save(versionId, [bc.id, sf.id], {
      mode: "save",
      original: null,
      identity,
      cells: [
        { month: "2026-08", amount: "5000" },
        { month: "2026-09", amount: "5000" },
      ],
    });
    await save(versionId, [bc.id], {
      mode: "save",
      original: key,
      identity,
      cells: [
        { month: "2026-08", amount: "7000" },
        { month: "2026-09", amount: "" },
      ],
    });
    const data = await loadVersion(db, versionId);
    const bcRows = data?.ps.filter((p) => p.scenarioId === bc.id) ?? [];
    expect(bcRows.map((p) => [p.month, p.amount])).toEqual([["2026-08", "7000.00"]]);
    expect(data?.ps.filter((p) => p.scenarioId === sf.id)).toHaveLength(2);
  });

  it("renomme l'identité sur tous les mois de prévision de la ligne", async () => {
    const { versionId, bc } = await setup(db);
    await save(versionId, [bc.id], {
      mode: "save",
      original: null,
      identity,
      cells: [
        { month: "2026-08", amount: "100" },
        { month: "2026-09", amount: "200" },
      ],
    });
    await save(versionId, [bc.id], {
      mode: "save",
      original: key,
      identity: { ...identity, product: "Formation" },
      cells: [],
    });
    const data = await loadVersion(db, versionId);
    expect(data?.ps.map((p) => p.product)).toEqual(["Formation", "Formation"]);
  });

  it("supprime la ligne et refuse un mois réel", async () => {
    const { versionId, bc } = await setup(db);
    await save(versionId, [bc.id], {
      mode: "save",
      original: null,
      identity,
      cells: [{ month: "2026-08", amount: "100" }],
    });
    await expect(
      save(versionId, [bc.id], {
        mode: "save",
        original: key,
        identity,
        cells: [{ month: "2026-03", amount: "100" }],
      }),
    ).rejects.toThrow(/2026-03/);
    await save(versionId, [bc.id], { mode: "delete", original: key, identity, cells: [] });
    expect((await loadVersion(db, versionId))?.ps).toHaveLength(0);
  });

  it("refuse de renommer vers l'identité d'une autre ligne existante", async () => {
    const { versionId, bc } = await setup(db);
    for (const product of ["Advanced Support", "Formation"]) {
      await save(versionId, [bc.id], {
        mode: "save",
        original: null,
        identity: { ...identity, product },
        cells: [{ month: "2026-08", amount: "100" }],
      });
    }
    await expect(
      save(versionId, [bc.id], {
        mode: "save",
        original: key,
        identity: { ...identity, product: "Formation" },
        cells: [],
      }),
    ).rejects.toThrow(/existe déjà/);
  });
});
