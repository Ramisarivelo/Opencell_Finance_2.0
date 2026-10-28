import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { type Db, pushLocalSchema } from "@/lib/db";
import { PREDICTION_ARCHIVE_GUARDS_SQL } from "@/lib/db/prediction-guards";
import * as schema from "@/lib/db/schema";
import { PrivatePredictionArchives } from "./private-archives";
import { PredictionRepository, type PreparationInput } from "./repository";
import { DEFAULT_LIMITS, rowsHash } from "./source-extraction";

const keys = () =>
  new PrivatePredictionArchives("SYNTHETIC-TEST", {
    "SYNTHETIC-TEST": Buffer.alloc(32, 7).toString("base64"),
  });
const session = async () => ({ email: "test@synthetic.example", role: "editor" as const });
function emptyInput(): PreparationInput {
  const part = { rows: [], expectedRows: 0, receivedRows: 0, partitions: 0, sha256: rowsHash([]) };
  return {
    sources: { history: part, forecast: part, queries: 6, limits: DEFAULT_LIMITS },
    clients: {},
    context: {
      runId: randomUUID(),
      closingDate: "2026-09-30",
      extractedAt: "2026-09-30T12:00:00Z",
      modelVersion: "SYNTHETIC-TEST",
      rulesVersion: "SYNTHETIC-TEST",
      featureVersion: "SYNTHETIC-TEST",
    },
    provenance: {
      datasetId: "11111111-1111-4111-8111-111111111111",
      startedAt: "2026-09-30T11:00:00Z",
      finishedAt: "2026-09-30T12:00:00Z",
      refreshStamp: "SYNTHETIC",
      consistency: "COUNTS_AND_REFRESH_HISTORY_ONLY",
    },
  };
}
it("INT03 restores the same archived run after closing and reopening a disk database", async () => {
  const parent = resolve(process.env.PREDICTION_TEST_TEMP_ROOT ?? tmpdir());
  const folder = await mkdtemp(join(parent, "opencell-int03-synthetic-"));
  // Only this freshly-created synthetic directory can be removed.
  const target = resolve(folder);
  if (
    !target.startsWith(parent + sep) ||
    !target.slice(parent.length + 1).startsWith("opencell-int03-synthetic-")
  )
    throw new Error("UNSAFE_TEST_CLEANUP_PATH");

  let client: PGlite | null = new PGlite(folder);
  try {
    const firstDb = drizzle({ client, schema, casing: "snake_case" });
    await migrate(firstDb, { migrationsFolder: "drizzle" });
    const first = new PredictionRepository(firstDb as unknown as Db, "SYNTHETIC-DISK", session, keys());
    const prepared = await first.prepare(emptyInput());
    const original = await first.loadRequest(prepared.runId);
    const snapshot = await client.dumpDataDir();
    await client.close();
    client = null;
    client = new PGlite(`memory://opencell-int03-${randomUUID()}`, { loadDataDir: snapshot });
    const secondDb = drizzle({ client, schema, casing: "snake_case" });
    const second = new PredictionRepository(secondDb as unknown as Db, "SYNTHETIC-DISK", session, keys());
    expect(await second.loadRequest(prepared.runId)).toEqual(original);
    expect((await second.getRun(prepared.runId)).state).toBe("PREPARED");
  } finally {
    if (client) await client.close();
    await rm(target, { recursive: true, force: true });
  }
}, 30000);
it("INT03 installs the same guards through local schema synchronization", async () => {
  const client = new PGlite();
  try {
    const db = drizzle({ client, schema, casing: "snake_case" });
    await pushLocalSchema(db);
    const repository = new PredictionRepository(db as unknown as Db, "SYNTHETIC-LOCAL", session, keys());
    const saved = await repository.prepare(emptyInput());
    await expect(
      client.query("DELETE FROM prediction_snapshot WHERE run_id=$1", [saved.runId]),
    ).rejects.toThrow("PREDICTION_FROZEN_RECORD");
    expect(await repository.readArchive(saved.runId, "request")).toBeTruthy();
  } finally {
    await client.close();
  }
}, 30000);
it("INT03 SQL migration and local frozen-record guards have not drifted", async () => {
  const migration = await readFile("drizzle/0010_prediction_private_archives.sql", "utf8");
  expect(migration).toContain(PREDICTION_ARCHIVE_GUARDS_SQL.trim());
});
