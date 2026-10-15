import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import type { MrrContent } from "../engine/model";
import { exportMrr, importMrr } from "../workbook";
import { buildBillingSource } from "./billing-source";
import { applyPatch, createMrr, listChanges, loadVersion, validateVersion } from "./repository";

describe("cycle de vie MRR en Postgres", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    db = await createTestDb();
  });
  const content: MrrContent = {
    horizon: { start: "2025-12", end: "2026-12" },
    scenarios: [{ key: "BC", code: "BC", label: "Board - Forecast" }],
    lines: [
      {
        scenarioKey: "BC",
        client: "Client test",
        projectCode: "LIC-001",
        product: "Licence",
        frequency: "Monthly",
        vatPercent: "20",
        origin: "fact_revenue",
        values: { "2025-12": "100.00", "2026-01": "100.00", "2026-02": "120.00" },
      },
    ],
    ps: [
      {
        scenarioKey: "BC",
        client: "Client test",
        projectCode: "PS-001",
        product: "Conseil",
        month: "2026-03",
        amount: "500.00",
        vatPercent: "20",
        source: "manual",
        sourceCell: null,
        sourceSheet: null,
      },
    ],
  };
  it("verrouille les réels, refuse une révision périmée et conserve la version validée", async () => {
    const created = await createMrr(db, {
      closingMonth: "2026-01",
      content,
      origin: "fact_revenue",
      actualsSource: "fact_revenue",
      actor: "test@example.test",
      summary: "Test",
    });
    const draft = await loadVersion(db, created.versionId);
    if (!draft) throw new Error("Version absente");
    const lineId = draft.lines[0].id;
    await expect(
      applyPatch(db, {
        versionId: created.versionId,
        revision: 1,
        actor: "test@example.test",
        kind: "test",
        summary: "Réel interdit",
        patch: { values: [{ lineId, month: "2026-01", amount: "999" }] },
      }),
    ).rejects.toThrow("verrouillé");
    expect((await loadVersion(db, created.versionId))?.lines[0].values["2026-01"]).toBe("100.00");
    const changed = await applyPatch(db, {
      versionId: created.versionId,
      revision: 1,
      actor: "test@example.test",
      kind: "test",
      summary: "Prévision",
      patch: { values: [{ lineId, month: "2026-02", amount: "150" }] },
    });
    await expect(
      applyPatch(db, {
        versionId: created.versionId,
        revision: 1,
        actor: "test@example.test",
        kind: "test",
        summary: "Conflit",
        patch: {},
      }),
    ).rejects.toThrow("entre-temps");
    const validated = await validateVersion(db, {
      versionId: changed.versionId,
      revision: changed.revision,
      actor: "test@example.test",
    });
    const fork = await applyPatch(db, {
      versionId: validated.id,
      revision: validated.revision,
      actor: "other@example.test",
      kind: "test",
      summary: "Nouvelle version",
      patch: { values: [{ lineId, month: "2026-02", amount: "200" }] },
    });
    expect(fork.forked).toBe(true);
    expect((await loadVersion(db, validated.id))?.lines[0].values["2026-02"]).toBe("150.00");
    const next = await loadVersion(db, fork.versionId);
    expect(next?.lines[0].values["2026-02"]).toBe("200.00");
    expect(next?.version.number).toBe(2);
    expect((await listChanges(db, created.mrrId)).map((c) => c.actor)).toContain("other@example.test");
    const frozen = await loadVersion(db, validated.id);
    if (!frozen) throw new Error("Version absente");
    const billing = buildBillingSource(frozen);
    expect(billing.records.some((r) => r.sourceBlock === "Professional Services")).toBe(true);
    const workbook = await exportMrr(frozen);
    expect(workbook.worksheets.map((s) => s.name)).toEqual(["Summary", "Board - Forecast"]);
    const buffer = await workbook.xlsx.writeBuffer();
    const imported = await importMrr(new File([new Uint8Array(buffer)], "MRR.xlsx"), "2026-01");
    expect(imported.lines[0].values["2026-02"]).toBe("150.00");
    expect(imported.ps[0].amount).toBe("500.00");
    expect(imported.scenarios[0].code).toBe("BC");
  });
});
