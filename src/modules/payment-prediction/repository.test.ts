import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { PrivatePredictionArchives } from "./private-archives";
import { type PersistencePrincipal, PredictionRepository, type PreparationInput } from "./repository";
import { DEFAULT_LIMITS, type RawRow, rowsHash } from "./source-extraction";
import { CLIENTS, raw } from "./source-test-fixtures";

const client = new PGlite();
let db: Db;
const keys = new PrivatePredictionArchives("SYNTHETIC-TEST", {
  "SYNTHETIC-TEST": Buffer.alloc(32, 7).toString("base64"),
});
function input(): PreparationInput {
  const scope = (rows: RawRow[]) => ({
    rows,
    expectedRows: rows.length,
    receivedRows: rows.length,
    partitions: 1,
    sha256: rowsHash(rows),
  });
  return {
    sources: {
      history: scope([
        raw({
          Source: "Legacy",
          "Invoice date": "2026-08-01",
          "Date paid": "2026-08-31",
          "Payment status": "Paid",
        }),
      ]),
      forecast: scope([raw(), raw({ Scenario: "Sales Funnels", "Base Amount Ex VAT": "200.00" })]),
      queries: 6,
      limits: DEFAULT_LIMITS,
    },
    context: {
      runId: randomUUID(),
      closingDate: "2026-09-30",
      modelVersion: "SYNTHETIC-TEST",
      rulesVersion: "SYNTHETIC-TEST",
      featureVersion: "SYNTHETIC-TEST",
      extractedAt: "2026-09-30T12:00:00Z",
    },
    clients: CLIENTS,
    provenance: {
      datasetId: "11111111-1111-4111-8111-111111111111",
      startedAt: "2026-09-30T11:55:00Z",
      finishedAt: "2026-09-30T12:00:00Z",
      refreshStamp: "SYNTHETIC-TEST",
      consistency: "COUNTS_AND_REFRESH_HISTORY_ONLY",
    },
  };
}
function environment() {
  const scope = `SYNTHETIC-${randomUUID()}`;
  let actor: PersistencePrincipal | null = { email: "editor@synthetic.example", role: "editor" };
  const session = async () => actor;
  return {
    scope,
    repository: new PredictionRepository(db, scope, session, keys),
    session,
    setActor: (value: PersistencePrincipal | null) => {
      actor = value;
    },
  };
}
beforeAll(async () => {
  // No remote connection. Test the actual SQL migrations, including guards/grants.
  await client.exec("CREATE ROLE powerbi_reader");
  const typed = drizzle({ client, schema, casing: "snake_case" });
  await migrate(typed, { migrationsFolder: "drizzle" });
  await migrate(typed, { migrationsFolder: "drizzle" });
  db = typed as unknown as Db;
}, 30000);
afterAll(async () => {
  await client.close();
});
describe("INT03 transactional repository on migrated in-memory PostgreSQL", () => {
  it("persists prepared events, scenarios, snapshots and five private archives without results", async () => {
    const e = environment(),
      source = input(),
      before = JSON.stringify(source);
    const r = await e.repository.prepare(source);
    expect(r).toMatchObject({ reused: false, state: "PREPARED", publicationAuthorized: false });
    const archives = await db
      .select()
      .from(schema.predictionArchive)
      .where(eq(schema.predictionArchive.runId, r.runId));
    const snapshots = await db
      .select()
      .from(schema.predictionSnapshot)
      .where(eq(schema.predictionSnapshot.runId, r.runId));
    expect(archives).toHaveLength(5);
    expect(snapshots).toHaveLength(2);
    expect(await e.repository.listPreparedEvents(r.runId)).toHaveLength(2);
    const events = await db
      .select()
      .from(schema.predictionEvent)
      .where(eq(schema.predictionEvent.runId, r.runId));
    expect(events).toHaveLength(1);
    expect(events[0]).not.toHaveProperty("predictedDatePaymentExpected");
    expect(await e.repository.readArchive(r.runId, "history_raw")).toEqual(source.sources.history.rows);
    expect(await e.repository.readArchive(r.runId, "forecast_raw")).toEqual(source.sources.forecast.rows);
    expect((await e.repository.loadRequest(r.runId)).forecastEvents).toHaveLength(2);
    expect(JSON.stringify(source)).toBe(before);
  });
  it("reuses a run despite new click IDs and extraction timestamps", async () => {
    const e = environment(),
      source = input();
    const first = await e.repository.prepare(source);
    const retry = {
      ...source,
      context: { ...source.context, runId: randomUUID(), extractedAt: "2026-09-30T13:00:00Z" },
      provenance: { ...source.provenance, finishedAt: "2026-09-30T13:00:00Z" },
    };
    const second = await e.repository.prepare(retry);
    expect(second).toMatchObject({ runId: first.runId, reused: true });
    expect((await e.repository.loadRequest(first.runId)).runId).toBe(first.runId);
    expect(
      await db.select().from(schema.predictionRun).where(eq(schema.predictionRun.scopeId, e.scope)),
    ).toHaveLength(1);
  });
  it("handles simultaneous identical submissions from separate repository instances", async () => {
    const e = environment(),
      source = input();
    const other = new PredictionRepository(db, e.scope, e.session, keys);
    const results = await Promise.all([
      e.repository.prepare(source),
      other.prepare({ ...source, context: { ...source.context, runId: randomUUID() } }),
    ]);
    expect(new Set(results.map((r) => r.runId)).size).toBe(1);
    expect(results.filter((r) => r.reused)).toHaveLength(1);
    const archives = await db
      .select()
      .from(schema.predictionArchive)
      .where(eq(schema.predictionArchive.runId, results[0].runId));
    expect(archives).toHaveLength(5);
  });
  it("creates new versions for changed source or rules without changing the old run", async () => {
    const e = environment(),
      source = input(),
      first = await e.repository.prepare(source);
    const changed = input();
    changed.context.rulesVersion = "SYNTHETIC-NEW-RULES";
    const next = await e.repository.prepare(changed);
    expect(next.runId).not.toBe(first.runId);
    expect((await e.repository.loadRequest(first.runId)).rulesVersion).toBe("SYNTHETIC-TEST");
    const updated = input();
    updated.sources.forecast.rows[0]["Base Amount Ex VAT"] = "101.00";
    updated.sources.forecast.sha256 = rowsHash(updated.sources.forecast.rows);
    const third = await e.repository.prepare(updated);
    expect(third.runId).not.toBe(first.runId);
  });
  it("treats reordered raw rows as the same content rather than a new run", async () => {
    const e = environment(),
      source = input(),
      first = await e.repository.prepare(source);
    const retry = structuredClone(source);
    retry.context.runId = randomUUID();
    retry.sources.forecast.rows.reverse();
    const second = await e.repository.prepare(retry);
    expect(second).toMatchObject({ runId: first.runId, reused: true });
  });
  it("archives an all-empty preparation without fabricating events", async () => {
    const e = environment(),
      source = input();
    for (const stream of ["history", "forecast"] as const)
      source.sources[stream] = {
        rows: [],
        expectedRows: 0,
        receivedRows: 0,
        partitions: 0,
        sha256: rowsHash([]),
      };
    const saved = await e.repository.prepare(source);
    expect(await e.repository.listPreparedEvents(saved.runId)).toEqual([]);
    expect((await e.repository.loadRequest(saved.runId)).forecastEvents).toEqual([]);
  });
  it("refuses reuse of a click ID for a different payload", async () => {
    const e = environment(),
      source = input();
    await e.repository.prepare(source);
    await expect(
      e.repository.prepare({ ...source, context: { ...source.context, rulesVersion: "OTHER" } }),
    ).rejects.toThrow("PREDICTION_RUN_ID_CONFLICT");
  });
  it("enforces session, editor role and revocation before persistence", async () => {
    const e = environment();
    for (const actor of [
      null,
      { email: "none@synthetic.example", role: null },
      { email: "viewer@synthetic.example", role: "viewer" },
    ] as const) {
      e.setActor(actor);
      await expect(e.repository.prepare(input())).rejects.toThrow("PREDICTION_ACCESS_DENIED");
    }
    expect(
      await db.select().from(schema.predictionRun).where(eq(schema.predictionRun.scopeId, e.scope)),
    ).toHaveLength(0);
  });
  it("allows scoped viewer reads but rejects cross-scope/admin reads", async () => {
    const e = environment(),
      saved = await e.repository.prepare(input());
    e.setActor({ email: "viewer@synthetic.example", role: "viewer" });
    expect((await e.repository.getRun(saved.runId)).id).toBe(saved.runId);
    expect(await e.repository.readArchive(saved.runId, "request")).toBeTruthy();
    const foreign = new PredictionRepository(
      db,
      "OTHER-SCOPE",
      async () => ({ email: "admin@synthetic.example", role: "admin" }),
      keys,
    );
    await expect(foreign.getRun(saved.runId)).rejects.toThrow("PREDICTION_RUN_NOT_FOUND");
    await expect(foreign.readArchive(saved.runId, "request")).rejects.toThrow("PREDICTION_RUN_NOT_FOUND");
    e.setActor(null);
    await expect(e.repository.readArchive(saved.runId, "request")).rejects.toThrow(
      "PREDICTION_ACCESS_DENIED",
    );
  });
  it("rolls back the entire preparation if audit persistence fails", async () => {
    const e = environment();
    e.setActor({ email: "rollback@synthetic.example", role: "editor" });
    await client.exec(`CREATE OR REPLACE FUNCTION synthetic_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.actor = 'rollback@synthetic.example' THEN RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_fail_audit();`);
    const source = input();
    await expect(e.repository.prepare(source)).rejects.toThrow();
    expect(
      await db.select().from(schema.predictionRun).where(eq(schema.predictionRun.id, source.context.runId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.predictionArchive)
        .where(eq(schema.predictionArchive.runId, source.context.runId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.predictionSnapshot)
        .where(eq(schema.predictionSnapshot.runId, source.context.runId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.predictionEvent)
        .where(eq(schema.predictionEvent.runId, source.context.runId)),
    ).toHaveLength(0);
  });
  it("never trusts a mutated extraction hash or an invalid context", async () => {
    const e = environment(),
      source = input();
    source.sources.history.rows[0]["Date paid"] = "2026-09-01";
    await expect(e.repository.prepare(source)).rejects.toThrow("MAPPING_SOURCE_INTEGRITY_MISMATCH");
    const other = input();
    other.provenance.finishedAt = "2026-09-30T11:00:00Z";
    await expect(e.repository.prepare(other)).rejects.toThrow("PREPARATION_PROVENANCE_INVALID");
    expect(
      await db.select().from(schema.predictionRun).where(eq(schema.predictionRun.scopeId, e.scope)),
    ).toHaveLength(0);
  });
  it("retains private archives when shared Fact_Revenue snapshots are replaced", async () => {
    const e = environment(),
      saved = await e.repository.prepare(input());
    const [shared] = await db
      .insert(schema.factRevenueSnapshot)
      .values({ fetchedBy: "test@synthetic.example", datasetId: "SYNTHETIC", rowCount: 0 })
      .returning();
    await db.delete(schema.factRevenueSnapshot).where(eq(schema.factRevenueSnapshot.id, shared.id));
    expect(await e.repository.readArchive(saved.runId, "forecast_raw")).toHaveLength(2);
    expect(
      await db
        .select()
        .from(schema.predictionSnapshot)
        .where(eq(schema.predictionSnapshot.runId, saved.runId)),
    ).toHaveLength(2);
  });
  it("protects frozen snapshots, input events, archives and run metadata at SQL level", async () => {
    const e = environment(),
      saved = await e.repository.prepare(input());
    await expect(
      client.query("UPDATE prediction_snapshot SET row_count = 99 WHERE run_id = $1", [saved.runId]),
    ).rejects.toThrow("PREDICTION_FROZEN_RECORD");
    await expect(
      client.query("DELETE FROM prediction_archive WHERE run_id = $1", [saved.runId]),
    ).rejects.toThrow("PREDICTION_FROZEN_RECORD");
    await expect(
      client.query("UPDATE prediction_event SET client_id = 'changed' WHERE run_id = $1", [saved.runId]),
    ).rejects.toThrow("PREDICTION_FROZEN_RECORD");
    await expect(
      client.query("UPDATE prediction_run SET model_version = 'changed' WHERE id = $1", [saved.runId]),
    ).rejects.toThrow("PREDICTION_FROZEN_RUN");
    await expect(client.query("DELETE FROM prediction_run WHERE id = $1", [saved.runId])).rejects.toThrow(
      "PREDICTION_RUN_RETENTION_HOLD",
    );
  });
  it("does not grant raw prediction tables to PUBLIC or the Power BI reader", async () => {
    for (const name of [
      "prediction_run",
      "prediction_snapshot",
      "prediction_archive",
      "prediction_archive_chunk",
      "prediction_event",
      "prediction_event_scenario",
      "prediction_observation",
    ]) {
      const result = await client.query<{ allowed: boolean }>(
        "select has_table_privilege('powerbi_reader', $1, 'SELECT') as allowed",
        [name],
      );
      expect(result.rows[0].allowed).toBe(false);
    }
  });
  it("binds snapshots to archives from their own run", async () => {
    const e = environment(),
      first = await e.repository.prepare(input());
    const nextInput = input();
    nextInput.context.rulesVersion = "NEXT";
    const next = await e.repository.prepare(nextInput);
    const [archive] = await db
      .select()
      .from(schema.predictionArchive)
      .where(eq(schema.predictionArchive.runId, first.runId));
    await expect(
      db.insert(schema.predictionSnapshot).values({
        id: randomUUID(),
        runId: next.runId,
        kind: "CROSS_RUN",
        archiveId: archive.id,
        datasetId: "11111111-1111-4111-8111-111111111111",
        sourceSha256: "a".repeat(64),
        rowCount: 0,
        extractedAt: new Date(),
        provenance: {},
      }),
    ).rejects.toThrow();
  });
  it("records creation/reuse/reads without plaintext archive content in audit", async () => {
    const e = environment(),
      source = input(),
      first = await e.repository.prepare(source);
    await e.repository.prepare(source);
    await e.repository.readArchive(first.runId, "request");
    const logs = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, first.runId));
    expect(logs.map((l) => l.action)).toEqual(
      expect.arrayContaining(["prepare.created", "prepare.reused", "archive.read"]),
    );
    expect(logs.filter((l) => l.action === "prepare.created")).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain("SYNTHETIC CLIENT");
  });
});
