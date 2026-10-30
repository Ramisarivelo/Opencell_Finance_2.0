import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type { PredictionCreationConfig } from "./config";
import { CONTRACT_VERSION } from "./contracts";
import { cancelPredictionRun, getPredictionRun, queuePredictionRun, validClosingDate } from "./service";

const client = new PGlite();
let db: Db;
const scopeId = `SYNTHETIC-${randomUUID()}`;
const config: PredictionCreationConfig = {
  enabled: true,
  scopeId,
  contractVersion: CONTRACT_VERSION,
  modelVersion: "SYNTHETIC-TEST",
  rulesVersion: "SYNTHETIC-TEST",
  featureVersion: "SYNTHETIC-TEST",
  identityVersion: "evt-v1",
  maxBodyBytes: 4_096,
  maxAttempts: 2,
};
const editor = { email: "editor@synthetic.example", role: "editor" as const };
const viewer = { email: "viewer@synthetic.example", role: "viewer" as const };

async function seedSources(target: Db) {
  await target
    .insert(schema.factRevenueSnapshot)
    .values({ fetchedBy: "test@synthetic.example", datasetId: "SYNTHETIC", rowCount: 0 });
  const runId = randomUUID();
  await target.insert(schema.billingRevenueRun).values({
    id: runId,
    createdBy: "test@synthetic.example",
    closingMonth: "2026-06",
    sourceKind: "import",
    sourceRef: "synthetic.xlsx",
    options: {} as never,
    status: "active",
  });
  await target.insert(schema.billingRevenueLine).values({ runId, lineNo: 1, scenario: "BC" });
}

beforeAll(async () => {
  await client.exec("CREATE ROLE powerbi_reader");
  const typed = drizzle({ client, schema, casing: "snake_case" });
  await migrate(typed, { migrationsFolder: "drizzle" });
  db = typed as unknown as Db;
  await seedSources(db);
}, 30_000);
afterAll(async () => {
  await client.close();
});

describe("Sources lues en base", () => {
  it("refuse de mettre en file sans Fact_Revenue ni facturation publiée", async () => {
    const empty = new PGlite();
    try {
      await empty.exec("CREATE ROLE powerbi_reader");
      const typed = drizzle({ client: empty, schema, casing: "snake_case" });
      await migrate(typed, { migrationsFolder: "drizzle" });
      const bare = typed as unknown as Db;
      await expect(queuePredictionRun(bare, config, editor, "2026-09-30")).rejects.toMatchObject({
        code: "FACT_REVENUE_MISSING",
      });
      await bare
        .insert(schema.factRevenueSnapshot)
        .values({ fetchedBy: "test@synthetic.example", datasetId: "SYNTHETIC", rowCount: 0 });
      await expect(queuePredictionRun(bare, config, editor, "2026-09-30")).rejects.toMatchObject({
        code: "FORECAST_NOT_PUBLISHED",
      });
    } finally {
      await empty.close();
    }
  }, 30_000);

  it("crée un nouveau traitement après une actualisation de Fact_Revenue", async () => {
    const before = await queuePredictionRun(db, config, editor, "2026-06-30");
    await db
      .insert(schema.factRevenueSnapshot)
      .values({ fetchedBy: "test@synthetic.example", datasetId: "SYNTHETIC", rowCount: 0 });
    const after = await queuePredictionRun(db, config, editor, "2026-06-30");
    expect(after.reused).toBe(false);
    expect(after.runId).not.toBe(before.runId);
  });
});

describe("INT05 API service contract", () => {
  it("queues once per scope, closing date and frozen versions", async () => {
    const first = await queuePredictionRun(db, config, editor, "2026-09-30");
    const again = await queuePredictionRun(db, config, editor, "2026-09-30");
    expect(first).toMatchObject({ state: "QUEUED", attempts: 0, reused: false });
    expect(first.progress).toEqual({ current: 0, total: 5, percent: 0 });
    expect(again.runId).toBe(first.runId);
    expect(again.reused).toBe(true);
  });

  it("rejects non month-end, out-of-range and unauthorized requests", async () => {
    await expect(queuePredictionRun(db, config, editor, "2026-09-29")).rejects.toMatchObject({
      code: "PREDICTION_INPUT_INVALID",
      status: 400,
    });
    await expect(queuePredictionRun(db, config, editor, "1999-12-31")).rejects.toMatchObject({
      status: 400,
    });
    await expect(queuePredictionRun(db, config, viewer, "2026-08-31")).rejects.toMatchObject({
      code: "PREDICTION_ACCESS_DENIED",
      status: 403,
    });
    expect(() => validClosingDate("2026-10-31")).not.toThrow();
  });

  it("lets a viewer read but only an editor cancel", async () => {
    const job = await queuePredictionRun(db, config, editor, "2026-07-31");
    expect(await getPredictionRun(db, scopeId, viewer, job.runId)).toMatchObject({ state: "QUEUED" });
    await expect(cancelPredictionRun(db, scopeId, viewer, job.runId)).rejects.toMatchObject({ status: 403 });
    expect(await cancelPredictionRun(db, scopeId, editor, job.runId)).toMatchObject({
      state: "CANCELLED",
      cancelRequestedAt: expect.any(String),
    });
    await expect(cancelPredictionRun(db, scopeId, editor, job.runId)).rejects.toMatchObject({
      code: "PREDICTION_JOB_TERMINAL",
      status: 409,
    });
  });
});
