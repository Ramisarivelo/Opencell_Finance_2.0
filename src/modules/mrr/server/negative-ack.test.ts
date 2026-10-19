import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import type { MrrContent } from "../engine/model";
import { listNegatives, unconfirmedCount } from "../engine/negatives";
import { journalText } from "../journal-text";
import { buildBillingSource } from "./billing-source";
import {
  applyPatch,
  createMrr,
  duplicateVersion,
  listChanges,
  loadNegativeAcks,
  loadVersion,
  setNegativeAcks,
  validateVersion,
} from "./repository";

const actor = "finance@example.test";

/** Avoir : réel (janvier) et prévisionnel (mai) sur une ligne ; clôture en février. */
const content: MrrContent = {
  horizon: { start: "2025-12", end: "2026-12" },
  scenarios: [{ key: "BC", code: "BC", label: "Board - Forecast" }],
  lines: [
    {
      scenarioKey: "BC",
      client: "Acme",
      projectCode: "SU-ACME-01",
      projectName: "Plateforme",
      product: "License",
      frequency: "Monthly",
      vatPercent: "20",
      origin: "import",
      values: {
        "2025-12": "100.00",
        "2026-01": "-30.00",
        "2026-02": "100.00",
        "2026-03": "100.00",
        "2026-05": "-40.00",
      },
    },
  ],
  ps: [],
};

describe("MRR négatif : confirmation « avoir »", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    db = await createTestDb();
  });
  const create = () =>
    createMrr(db, {
      closingMonth: "2026-02",
      content,
      origin: "import",
      actualsSource: "import",
      actor,
      summary: "Test",
    });

  it("valide une version avec des négatifs non confirmés, puis les rend en lecture seule", async () => {
    const { versionId } = await create();
    const draft = await loadVersion(db, versionId);
    expect(draft && unconfirmedCount(listNegatives(draft))).toBe(2);
    const meta = await validateVersion(db, { versionId, revision: draft?.version.revision ?? 1, actor });
    expect(meta.status).toBe("VALIDATED");
    const keys = listNegatives(draft as NonNullable<typeof draft>).map((i) => i.key);
    await expect(setNegativeAcks(db, { versionId, cells: keys, confirm: true, actor })).rejects.toThrow();
  });

  it("confirme une ligne puis le reste, journalise, rend caduque la confirmation si le montant change", async () => {
    const { versionId } = await create();
    let data = (await loadVersion(db, versionId)) as NonNullable<Awaited<ReturnType<typeof loadVersion>>>;
    const [first, second] = listNegatives(data);
    const one = await setNegativeAcks(db, {
      versionId,
      cells: [first.key],
      confirm: true,
      note: "Avoir 123",
      actor,
    });
    expect(one.changed).toBe(1);
    // Reconfirmer une cellule déjà confirmée ne change rien.
    expect((await setNegativeAcks(db, { versionId, cells: [first.key], confirm: true, actor })).changed).toBe(
      0,
    );
    const acks = await loadNegativeAcks(db, versionId);
    expect(acks).toHaveLength(1);
    expect(acks[0]).toMatchObject({
      amount: "-30.00",
      note: "Avoir 123",
      confirmedBy: actor,
      month: "2026-01",
    });
    data = (await loadVersion(db, versionId)) as typeof data;
    expect(unconfirmedCount(listNegatives(data, acks))).toBe(1);

    const all = await setNegativeAcks(db, {
      versionId,
      cells: [first.key, second.key],
      confirm: true,
      actor,
    });
    expect(all.changed).toBe(1);
    expect(unconfirmedCount(listNegatives(data, await loadNegativeAcks(db, versionId)))).toBe(0);

    const changes = await listChanges(db, data.version.mrrId);
    const kinds = changes.filter((c) => c.kind === "negative.confirm");
    expect(kinds).toHaveLength(2);
    expect(journalText(kinds[kinds.length - 1], "en")).toMatch(/Credit note confirmed: Acme/);
    expect(journalText(kinds[0], "fr")).toMatch(/Avoir confirmé/);

    // Le montant d'une cellule confirmée change : la confirmation est caduque.
    const line = data.lines[0];
    await applyPatch(db, {
      versionId,
      revision: data.version.revision,
      patch: { values: [{ lineId: line.id, month: "2026-05", amount: "-55.00" }] },
      actor,
      kind: "mrr.edit",
      summary: "test",
    });
    data = (await loadVersion(db, versionId)) as typeof data;
    const after = listNegatives(data, await loadNegativeAcks(db, versionId));
    expect(after.find((i) => i.month === "2026-05")).toMatchObject({ amount: "-55.00", ack: null });
    expect(after.find((i) => i.month === "2026-01")?.ack).not.toBeNull();

    // Retrait possible sur un brouillon.
    const undo = await setNegativeAcks(db, { versionId, cells: [first.key], confirm: false, actor });
    expect(undo.changed).toBe(1);
    expect(unconfirmedCount(listNegatives(data, await loadNegativeAcks(db, versionId)))).toBe(2);
  });

  it("reporte les confirmations inchangées dans la version suivante et le journalise", async () => {
    const { versionId } = await create();
    let data = (await loadVersion(db, versionId)) as NonNullable<Awaited<ReturnType<typeof loadVersion>>>;
    const items = listNegatives(data);
    await setNegativeAcks(db, { versionId, cells: items.map((i) => i.key), confirm: true, actor });
    // Un montant change avant la validation : sa confirmation ne sera pas reportée.
    await applyPatch(db, {
      versionId,
      revision: data.version.revision,
      patch: { values: [{ lineId: data.lines[0].id, month: "2026-05", amount: "-41.00" }] },
      actor,
      kind: "mrr.edit",
      summary: "test",
    });
    data = (await loadVersion(db, versionId)) as typeof data;
    await validateVersion(db, { versionId, revision: data.version.revision, actor });
    const next = await duplicateVersion(db, { versionId, actor });
    const carried = await loadNegativeAcks(db, next.versionId);
    expect(carried).toHaveLength(1);
    expect(carried[0]).toMatchObject({ month: "2026-01", amount: "-30.00", confirmedBy: actor });
    const nextData = (await loadVersion(db, next.versionId)) as typeof data;
    const status = listNegatives(nextData, carried);
    expect(status.map((i) => [i.month, i.ack !== null])).toEqual([
      ["2026-01", true],
      ["2026-05", false],
    ]);
    const changes = await listChanges(db, data.version.mrrId);
    const carry = changes.find((c) => c.kind === "negative.carry");
    expect(carry?.versionId).toBe(next.versionId);
    expect(journalText(carry as NonNullable<typeof carry>, "en")).toMatch(
      /1 credit-note confirmation carried over from version v\d+/,
    );
  });

  it("transmet le MRR négatif et son statut de confirmation à la Base de facturation", async () => {
    const { versionId } = await create();
    let data = (await loadVersion(db, versionId)) as NonNullable<Awaited<ReturnType<typeof loadVersion>>>;
    const [first] = listNegatives(data);
    await setNegativeAcks(db, { versionId, cells: [first.key], confirm: true, actor });
    await validateVersion(db, { versionId, revision: data.version.revision, actor });
    data = (await loadVersion(db, versionId)) as typeof data;
    const source = buildBillingSource(data, "fr", await loadNegativeAcks(db, versionId));
    expect(source.errors).toEqual([]);
    const closing = source.records.filter((r) => r.sourceBlock === "Closing" && r.negativeMrr);
    expect(closing.map((r) => [r.period, r.amount, r.negativeMrr?.confirmed])).toEqual([
      ["2026-01-01", "-30.00", true],
      ["2026-05-01", "-40.00", false],
    ]);
    expect(source.metadata.negativeMrr).toEqual({ total: 2, unconfirmed: 1 });
  });
});
