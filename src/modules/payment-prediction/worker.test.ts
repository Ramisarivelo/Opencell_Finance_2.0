import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { CONTRACT_VERSION, type PredictionRequest } from "./contracts";
import { PredictionEngineError, PredictionSourceError } from "./errors";
import { PredictionJobRepository } from "./job-repository";
import { PrivatePredictionArchives } from "./private-archives";
import { PredictionRepository } from "./repository";
import { DEFAULT_LIMITS, type RawRow, rowsHash } from "./source-extraction";
import { CLIENTS, raw } from "./source-test-fixtures";
import { type WorkerDependencies, workOnce } from "./worker";

const client = new PGlite();
let db: Db;
const archives = new PrivatePredictionArchives("SYNTHETIC-TEST", {
  "SYNTHETIC-TEST": Buffer.alloc(32, 7).toString("base64"),
});

function sources() {
  const scope = (rows: RawRow[]) => ({
    rows,
    expectedRows: rows.length,
    receivedRows: rows.length,
    partitions: 1,
    sha256: rowsHash(rows),
  });
  return {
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
    datasetId: "11111111-1111-4111-8111-111111111111",
    startedAt: "2026-09-30T11:55:00Z",
    finishedAt: "2026-09-30T12:00:00Z",
    refreshStamp: "SYNTHETIC-TEST",
    consistency: "COUNTS_AND_REFRESH_HISTORY_ONLY" as const,
  };
}

function responseFor(request: PredictionRequest) {
  return {
    contractVersion: CONTRACT_VERSION,
    runId: request.runId,
    closingDate: request.closingDate,
    modelVersion: request.modelVersion,
    rulesVersion: request.rulesVersion,
    featureVersion: request.featureVersion,
    publicationAuthorized: false,
    rows: [...request.forecastEvents]
      .sort((a, b) => `${a.eventId}${a.scenario}`.localeCompare(`${b.eventId}${b.scenario}`))
      .map((event) => ({
        runId: request.runId,
        eventId: event.eventId,
        scenario: event.scenario,
        clientId: event.clientId,
        invoiceId: event.invoiceId,
        sourceExpectedPaymentDate: event.sourceExpectedPaymentDate,
        predictedDatePaymentExpected: "2026-10-30",
        predictedDelayDays: 15,
        method: "CLIENT_MEDIAN",
        status: "ESTIMATED",
        reasonCodes: ["FROZEN_CLIENT_MEDIAN"],
        historyInvoiceCount: 1,
        confidence: null,
        interval: null,
        modelVersion: request.modelVersion,
        rulesVersion: request.rulesVersion,
      })),
  };
}

async function queuedJob(maxAttempts = 2) {
  const scopeId = `SYNTHETIC-${randomUUID()}`;
  const job = await new PredictionJobRepository(db, scopeId).create({
    id: randomUUID(),
    actor: "editor@synthetic.example",
    closingDate: "2026-09-30",
    contractVersion: CONTRACT_VERSION,
    modelVersion: "SYNTHETIC-TEST",
    rulesVersion: "SYNTHETIC-TEST",
    featureVersion: "SYNTHETIC-TEST",
    identityVersion: "evt-v1",
    idempotencyKey: randomUUID(),
    maxAttempts,
  });
  return { scopeId, job: job.job };
}

function dependencies(scopeId: string, engine: (request: unknown) => Promise<unknown>): WorkerDependencies {
  return {
    db,
    config: { scopeId, workerId: "synthetic-worker", leaseSeconds: 30, idleMilliseconds: 1 },
    archives,
    clients: CLIENTS,
    verifyEngine: async () => {
      /* SYNTHETIC test double, never a business approval */
    },
    fetchSources: async () => sources(),
    engine,
  };
}

beforeAll(async () => {
  await client.exec("CREATE ROLE powerbi_reader");
  const typed = drizzle({ client, schema, casing: "snake_case" });
  await migrate(typed, { migrationsFolder: "drizzle" });
  db = typed as unknown as Db;
}, 30_000);
afterAll(async () => {
  await client.close();
});

describe("INT05 durable worker", () => {
  it("persists adapter parity and scenario invariance without Date paid", async () => {
    const { scopeId, job } = await queuedJob();
    let seen: PredictionRequest | null = null;
    const outcome = await workOnce(
      dependencies(scopeId, async (request) => {
        seen = request as PredictionRequest;
        return responseFor(seen);
      }),
    );
    expect(outcome).toEqual({ jobId: job.id, state: "COMPLETED" });
    expect(seen).not.toBeNull();
    const [stored] = await db.select().from(schema.predictionJob).where(eq(schema.predictionJob.id, job.id));
    expect(stored).toMatchObject({ state: "COMPLETED", progressCurrent: 5, attempts: 1 });
    const results = await db
      .select()
      .from(schema.predictionResult)
      .where(eq(schema.predictionResult.runId, job.id));
    expect(results).toHaveLength(2);
    expect(results[0]).not.toHaveProperty("datePaid");
    expect(results[0].predictedDatePaymentExpected).toBe("2026-10-30");
    expect(results[1].predictedDatePaymentExpected).toBe(results[0].predictedDatePaymentExpected);
    expect(results[1].predictedDelayDays).toBe(results[0].predictedDelayDays);
    const [run] = await db.select().from(schema.predictionRun).where(eq(schema.predictionRun.id, job.id));
    expect(run.state).toBe("COMPLETED");
  });

  it("fails closed when an engine reply leaks an observed payment date", async () => {
    const { scopeId, job } = await queuedJob();
    const outcome = await workOnce(
      dependencies(scopeId, async (request) => ({
        ...responseFor(request as PredictionRequest),
        datePaid: "2026-10-20",
      })),
    );
    expect(outcome).toEqual({ jobId: job.id, state: "FAILED", errorCode: "ENGINE_LABEL_LEAK" });
    const results = await db
      .select()
      .from(schema.predictionResult)
      .where(eq(schema.predictionResult.runId, job.id));
    expect(results).toHaveLength(0);
  });

  it("retries transient failures only up to the bounded attempt count", async () => {
    const { scopeId, job } = await queuedJob(2);
    const failing = async () => {
      throw new PredictionEngineError("NETWORK_FAILURE");
    };
    expect(await workOnce(dependencies(scopeId, failing))).toMatchObject({ state: "QUEUED" });
    expect(await workOnce(dependencies(scopeId, failing))).toBeNull(); // durable backoff
    await db
      .update(schema.predictionJob)
      .set({ availableAt: new Date(0) })
      .where(eq(schema.predictionJob.id, job.id));
    expect(await workOnce(dependencies(scopeId, failing))).toMatchObject({
      state: "FAILED",
      errorCode: "NETWORK_FAILURE",
    });
    expect(await workOnce(dependencies(scopeId, failing))).toBeNull();
    const [stored] = await db.select().from(schema.predictionJob).where(eq(schema.predictionJob.id, job.id));
    expect(stored).toMatchObject({ state: "FAILED", attempts: 2 });
  });

  it("honours cooperative cancellation without persisting partial results", async () => {
    const { scopeId, job } = await queuedJob();
    const worker = dependencies(scopeId, async (request) => {
      await new PredictionJobRepository(db, scopeId).cancel(job.id, "editor@synthetic.example");
      return responseFor(request as PredictionRequest);
    });
    const outcome = await workOnce(worker);
    expect(outcome).toEqual({ jobId: job.id, state: "CANCELLED", errorCode: "PREDICTION_JOB_CANCELLED" });
    const [stored] = await db.select().from(schema.predictionJob).where(eq(schema.predictionJob.id, job.id));
    expect(stored.state).toBe("CANCELLED");
    expect(
      await db.select().from(schema.predictionResult).where(eq(schema.predictionResult.runId, job.id)),
    ).toHaveLength(0);
  });
});

it("checks approval before extracting any real source", async () => {
  const { scopeId, job } = await queuedJob();
  let fetched = false;
  const worker = dependencies(scopeId, async () => {
    throw new Error("SHOULD_NOT_PREDICT");
  });
  worker.verifyEngine = async () => {
    throw new PredictionEngineError("MODEL_APPROVAL_PENDING");
  };
  worker.fetchSources = async () => {
    fetched = true;
    return sources();
  };
  expect(await workOnce(worker)).toMatchObject({ state: "FAILED", errorCode: "MODEL_APPROVAL_PENDING" });
  expect(fetched).toBe(false);
  expect(
    await db.select().from(schema.predictionRun).where(eq(schema.predictionRun.id, job.id)),
  ).toHaveLength(0);
});
it("reuses frozen archives on retry instead of extracting newer inputs", async () => {
  const { scopeId, job } = await queuedJob();
  let fetches = 0,
    predictions = 0;
  const worker = dependencies(scopeId, async (request) => {
    if (++predictions === 1) throw new PredictionEngineError("ENGINE_TIMEOUT");
    return responseFor(request as PredictionRequest);
  });
  worker.fetchSources = async () => {
    fetches++;
    return sources();
  };
  expect(await workOnce(worker)).toMatchObject({ state: "QUEUED" });
  await db
    .update(schema.predictionJob)
    .set({ availableAt: new Date(0) })
    .where(eq(schema.predictionJob.id, job.id));
  expect(await workOnce(worker)).toMatchObject({ state: "COMPLETED" });
  expect(fetches).toBe(1);
  expect(predictions).toBe(2);
  expect((await new PredictionJobRepository(db, scopeId).get(job.id)).attempts).toBe(2);
});
it("does not expose a second simultaneous job while a lease is active", async () => {
  const { scopeId, job } = await queuedJob();
  const repository = new PredictionJobRepository(db, scopeId);
  const claimed = await repository.claimNext("SYNTHETIC-OWNER", 30);
  expect(claimed?.id).toBe(job.id);
  expect(await repository.claimNext("ANOTHER-OWNER", 30)).toBeNull();
  await repository.cancel(job.id, "editor@synthetic.example");
});
it("bounds a stalled extraction and stores no predictions", async () => {
  const { scopeId, job } = await queuedJob(1);
  const worker = dependencies(scopeId, async () => {
    throw new Error("SHOULD_NOT_PREDICT");
  });
  worker.config.jobTimeoutMs = 100;
  worker.fetchSources = async () => new Promise(() => {});
  expect(await workOnce(worker)).toMatchObject({ state: "FAILED", errorCode: "PREDICTION_JOB_TIMEOUT" });
  expect(
    await db.select().from(schema.predictionResult).where(eq(schema.predictionResult.runId, job.id)),
  ).toHaveLength(0);
});
it("heartbeats during work longer than its initial lease", async () => {
  const { scopeId } = await queuedJob();
  const worker = dependencies(scopeId, async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 450));
    return responseFor(request as PredictionRequest);
  });
  worker.config.leaseSeconds = 0.3; // shortened synthetic test; env configuration requires >=5s
  expect(await workOnce(worker)).toMatchObject({ state: "COMPLETED" });
});

it("terminates an abandoned job after its last allowed attempt", async () => {
  const { scopeId, job } = await queuedJob(1);
  const repository = new PredictionJobRepository(db, scopeId);
  await repository.claimNext("DEAD-SYNTHETIC-WORKER", 30);
  await db
    .update(schema.predictionJob)
    .set({ leaseExpiresAt: new Date(0) })
    .where(eq(schema.predictionJob.id, job.id));
  expect(await repository.failExhausted()).toBe(1);
  expect(await repository.get(job.id)).toMatchObject({
    state: "FAILED",
    errorCode: "PREDICTION_WORKER_LEASE_EXPIRED",
  });
  expect(await repository.claimNext("NEW-SYNTHETIC-WORKER", 30)).toBeNull();
});
it.each([
  "missing-row",
  "scenario-divergence",
])("refuses inconsistent engine population: %s", async (fault) => {
  const { scopeId, job } = await queuedJob();
  const worker = dependencies(scopeId, async (request) => {
    const result = responseFor(request as PredictionRequest);
    if (fault === "missing-row") result.rows.pop();
    else result.rows[1].predictedDatePaymentExpected = "2026-11-02";
    return result;
  });
  expect(await workOnce(worker)).toMatchObject({ state: "FAILED", errorCode: "ENGINE_RESPONSE_INVALID" });
  expect(
    await db.select().from(schema.predictionResult).where(eq(schema.predictionResult.runId, job.id)),
  ).toHaveLength(0);
});

it("persists the provider Retry-After deadline instead of busy retrying", async () => {
  const { scopeId, job } = await queuedJob();
  const worker = dependencies(scopeId, async () => {
    throw new Error("SHOULD_NOT_PREDICT");
  });
  worker.fetchSources = async () => {
    throw new PredictionSourceError("HTTP_429", "Synthetic throttling", "Wait", 60);
  };
  expect(await workOnce(worker)).toMatchObject({ state: "QUEUED" });
  const repository = new PredictionJobRepository(db, scopeId);
  expect((await repository.get(job.id)).availableAt.getTime() - Date.now()).toBeGreaterThan(58_000);
  expect(await workOnce(worker)).toBeNull();
  await repository.cancel(job.id, "editor@synthetic.example");
});

it("binds a pre-existing INT03 archive without rewriting its runId or duplicating it", async () => {
  const { scopeId, job } = await queuedJob();
  const src = sources();
  const initial = await new PredictionRepository(
    db,
    scopeId,
    async () => ({ email: "editor@synthetic.example", role: "editor" }),
    archives,
  ).prepare({
    sources: src,
    clients: CLIENTS,
    context: {
      runId: randomUUID(),
      closingDate: job.closingDate,
      modelVersion: job.modelVersion,
      rulesVersion: job.rulesVersion,
      featureVersion: job.featureVersion,
      extractedAt: src.finishedAt,
    },
    provenance: {
      datasetId: src.datasetId,
      startedAt: src.startedAt,
      finishedAt: src.finishedAt,
      refreshStamp: src.refreshStamp,
      consistency: src.consistency,
    },
  });
  expect(initial.runId).not.toBe(job.id);
  let seen = "";
  expect(
    await workOnce(
      dependencies(scopeId, async (request) => {
        seen = (request as PredictionRequest).runId;
        return responseFor(request as PredictionRequest);
      }),
    ),
  ).toMatchObject({ state: "COMPLETED" });
  expect(seen).toBe(initial.runId);
  expect((await new PredictionJobRepository(db, scopeId).get(job.id)).preparedRunId).toBe(initial.runId);
  expect(
    await db.select().from(schema.predictionArchive).where(eq(schema.predictionArchive.runId, initial.runId)),
  ).toHaveLength(5);
  expect(
    await db.select().from(schema.predictionArchive).where(eq(schema.predictionArchive.runId, job.id)),
  ).toHaveLength(0);
  expect(
    await db.select().from(schema.predictionResult).where(eq(schema.predictionResult.runId, initial.runId)),
  ).toHaveLength(2);
  await expect(
    db.update(schema.predictionJob).set({ preparedRunId: job.id }).where(eq(schema.predictionJob.id, job.id)),
  ).rejects.toThrow();
});
