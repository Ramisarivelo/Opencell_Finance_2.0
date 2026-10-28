/** SYNTHETIC DB fixtures only: no real client, source extraction or engine. */

import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { readPredictionResults } from "./results";
import { DEFAULT_RESULT_FILTERS, parseResultParams, resultScenarioGroup } from "./results-contracts";

const client = new PGlite();
let db: Db;
const scope = "SYNTHETIC-INT07",
  runId = randomUUID(),
  jobId = randomUUID();
const actor = { email: "viewer@synthetic.example", role: "viewer" as const };
beforeAll(async () => {
  const typed = drizzle({ client, schema, casing: "snake_case" });
  await migrate(typed, { migrationsFolder: "drizzle" });
  db = typed as unknown as Db;
  await db.insert(schema.predictionRun).values({
    id: runId,
    scopeId: scope,
    createdBy: "test@synthetic.example",
    closingDate: "2026-09-30",
    contractVersion: "payment-prediction/1.0.0",
    modelVersion: "SYNTHETIC",
    rulesVersion: "SYNTHETIC",
    featureVersion: "SYNTHETIC",
    identityVersion: "evt-v1",
    idempotencyKey: randomUUID(),
    preparedHash: "a".repeat(64),
    state: "COMPLETED",
  });
  await db.insert(schema.predictionJob).values({
    id: jobId,
    scopeId: scope,
    preparedRunId: runId,
    createdBy: "test@synthetic.example",
    closingDate: "2026-09-30",
    contractVersion: "payment-prediction/1.0.0",
    modelVersion: "SYNTHETIC",
    rulesVersion: "SYNTHETIC",
    featureVersion: "SYNTHETIC",
    identityVersion: "evt-v1",
    idempotencyKey: randomUUID(),
    state: "COMPLETED",
    progressCurrent: 5,
    attempts: 1,
  });
  for (let i = 0; i < 60; i++) {
    const eventId = `SYNTHETIC-EVENT-${String(i).padStart(3, "0")}`;
    await db.insert(schema.predictionEvent).values({
      runId,
      eventId,
      clientId: `SYNTHETIC-CLIENT-${i % 3}`,
      invoiceDate: "2026-10-15",
      attributes: {
        billableCustomer: i === 0 ? "SYNTHETIC École %_client" : "SYNTHETIC Customer",
        project: `SYNTHETIC Project ${i}`,
        longCode: `SU-TEST-${i}`,
        shortCode: "SU",
        revenueCategory: "License",
        dueDate: "2026-11-15",
      },
    });
    for (const scenario of ["Board Forecast", "Sales Funnels", "Mid case"]) {
      await db.insert(schema.predictionEventScenario).values({
        runId,
        eventId,
        scenario,
        invoiceId: `SYNTHETIC-INV-${i}`,
        currency: scenario === "Mid case" ? "USD" : "EUR",
        baseAmountExVat: i === 0 ? null : scenario === "Sales Funnels" ? "200.00" : "100.00",
        sourceExpectedPaymentDate: "2026-11-01",
      });
      const status = i === 0 ? "REVIEW" : i === 1 ? "UNAVAILABLE" : i === 2 ? "OUT_OF_SCOPE" : "ESTIMATED";
      await db.insert(schema.predictionResult).values({
        runId,
        eventId,
        scenario,
        sourceExpectedPaymentDate: "2026-11-01",
        predictedDatePaymentExpected: status === "ESTIMATED" ? "2026-11-14" : null,
        predictedDelayDays: status === "ESTIMATED" ? 30 : null,
        method: status === "ESTIMATED" ? (i % 2 ? "COX" : "CLIENT_MEDIAN") : null,
        status,
        reasonCodes: ["SYNTHETIC_TEST_ONLY"],
        historyInvoiceCount: i % 10,
        confidence: null,
        interval: null,
        modelVersion: "SYNTHETIC",
        rulesVersion: "SYNTHETIC",
      });
    }
  }
}, 30_000);
afterAll(() => client.close());
const read = (patch: Partial<typeof DEFAULT_RESULT_FILTERS> = {}) =>
  readPredictionResults(db, scope, actor, jobId, { ...DEFAULT_RESULT_FILTERS, ...patch });
it("paginates on SQL rows while counts remain distinct events and money stays separated", async () => {
  const page = await read();
  expect(page.rows).toHaveLength(25);
  expect(page.pagination).toEqual({ page: 1, pageSize: 25, totalRows: 180, totalPages: 8 });
  expect(page.summary).toMatchObject({
    totalRows: 180,
    events: 60,
    estimated: 57,
    review: 1,
    unavailable: 1,
    outOfScope: 1,
  });
  expect(page.summary.amounts).toEqual(
    expect.arrayContaining([
      { scenario: "Board Forecast", currency: "EUR", knownRows: 59, missingRows: 1, amountExVat: "5900.00" },
      { scenario: "Sales Funnels", currency: "EUR", knownRows: 59, missingRows: 1, amountExVat: "11800.00" },
      { scenario: "Mid case", currency: "USD", knownRows: 59, missingRows: 1, amountExVat: "5900.00" },
    ]),
  );
  expect(page.jobId).toBe(jobId);
  expect(page.runId).toBe(runId);
  expect(page.publicationAuthorized).toBe(false);
  expect(JSON.stringify(page)).not.toMatch(/datePaid|date_paid|observedPaid|historicalInvoices/);
});
it.each([
  "BC",
  "SF",
] as const)("filters %s aliases without changing dates or source labels", async (scenario) => {
  const result = await read({ scenario, pageSize: 100 });
  expect(result.rows).toHaveLength(60);
  expect(new Set(result.rows.map((row) => row.scenarioGroup))).toEqual(new Set([scenario]));
  const predicted = result.rows.filter((row) => row.status === "ESTIMATED");
  expect(new Set(predicted.map((row) => row.predictedDatePaymentExpected))).toEqual(new Set(["2026-11-14"]));
  expect(result.rows[0].scenario).toBe(scenario === "BC" ? "Board Forecast" : "Sales Funnels");
});
it("searches clients, projects, ids, dates and amounts without wildcard or SQL interpolation", async () => {
  expect((await read({ q: "%_client" })).pagination.totalRows).toBe(3);
  expect((await read({ q: "école" })).pagination.totalRows).toBe(3);
  expect((await read({ q: "SYNTHETIC Project 59" })).pagination.totalRows).toBe(3);
  expect((await read({ q: "SYNTHETIC-INV-59" })).pagination.totalRows).toBe(3);
  expect((await read({ q: "14/11/2026" })).pagination.totalRows).toBe(171);
  expect((await read({ q: "200,00" })).pagination.totalRows).toBe(59);
  expect((await read({ q: "' OR 1=1 --" })).pagination.totalRows).toBe(0);
});
it("has stable page boundaries and clamps a page beyond the last", async () => {
  const first = await read(),
    second = await read({ page: 2 }),
    last = await read({ page: 999 });
  const keys = (rows: typeof first.rows) => rows.map((row) => JSON.stringify([row.eventId, row.scenario]));
  expect(keys(first.rows).filter((key) => keys(second.rows).includes(key))).toHaveLength(0);
  expect(last.pagination.page).toBe(8);
  expect(last.rows).toHaveLength(5);
});
it("filters review/abstentions and method with no fabricated date or confidence", async () => {
  const review = await read({ status: "REVIEW" });
  expect(review.rows).toHaveLength(3);
  expect(review.summary.events).toBe(1);
  expect(
    review.rows.every((row) => row.predictedDatePaymentExpected === null && row.confidence === null),
  ).toBe(true);
  const cox = await read({ method: "COX", pageSize: 100 });
  expect(cox.rows.every((row) => row.method === "COX")).toBe(true);
});
it("enforces reader role and scope, and performs no state change", async () => {
  await expect(
    readPredictionResults(db, scope, { ...actor, role: null }, jobId, DEFAULT_RESULT_FILTERS),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    readPredictionResults(db, "WRONG-SCOPE", actor, jobId, DEFAULT_RESULT_FILTERS),
  ).rejects.toMatchObject({ status: 404 });
  const before = await client.query("SELECT state, attempts FROM prediction_job");
  await read({ scenario: "BC" });
  const after = await client.query("SELECT state, attempts FROM prediction_job");
  expect(after.rows).toEqual(before.rows);
});
it.each([
  "q=%00",
  "page=0",
  "pageSize=10000",
  "scopeId=attacker",
  "scenario=XX",
  "page=1&page=2",
  `q=${"x".repeat(121)}`,
])("rejects unbounded or unknown filter %s", (query) =>
  expect(() => parseResultParams(new URLSearchParams(query))).toThrow());
it.each([
  ["Board - Forecast", "BC"],
  ["Base case", "BC"],
  ["Sales - Funnel", "SF"],
  ["Sales Funnels", "SF"],
  ["Mid case", "MC"],
  ["Worst case", "WC"],
  ["Autre scénario", null],
])("classifies %s into its billing scenario, never MC/WC into SF", (label, code) =>
  expect(resultScenarioGroup(label)).toBe(code));

it.each([
  "divergent-scenario",
  "missing-result",
  "not-ready",
])("blocks frozen data anomaly %s even when the bad scenario is filtered out", async (fault) => {
  const [oldRun] = await db.select().from(schema.predictionRun).where(eq(schema.predictionRun.id, runId));
  const [oldJob] = await db.select().from(schema.predictionJob).where(eq(schema.predictionJob.id, jobId));
  const freshRun = randomUUID(),
    freshJob = randomUUID(),
    freshScope = `SYNTHETIC-${randomUUID()}`;
  await db
    .insert(schema.predictionRun)
    .values({ ...oldRun, id: freshRun, scopeId: freshScope, idempotencyKey: randomUUID() });
  await db.insert(schema.predictionJob).values({
    ...oldJob,
    id: freshJob,
    scopeId: freshScope,
    preparedRunId: freshRun,
    idempotencyKey: randomUUID(),
    state: fault === "not-ready" ? "QUEUED" : "COMPLETED",
  });
  await db.insert(schema.predictionEvent).values({
    runId: freshRun,
    eventId: "SYNTHETIC-BAD-EVENT",
    clientId: "SYNTHETIC",
    invoiceDate: "2026-10-15",
    attributes: {},
  });
  for (const [index, scenario] of ["Board Forecast", "Sales Funnels"].entries()) {
    await db
      .insert(schema.predictionEventScenario)
      .values({ runId: freshRun, eventId: "SYNTHETIC-BAD-EVENT", scenario });
    if (index === 1 && fault === "missing-result") continue;
    await db.insert(schema.predictionResult).values({
      runId: freshRun,
      eventId: "SYNTHETIC-BAD-EVENT",
      scenario,
      predictedDatePaymentExpected: index === 1 ? "2026-11-15" : "2026-11-14",
      predictedDelayDays: index === 1 ? 31 : 30,
      method: "CLIENT_MEDIAN",
      status: "ESTIMATED",
      reasonCodes: [],
      historyInvoiceCount: 1,
      modelVersion: "SYNTHETIC",
      rulesVersion: "SYNTHETIC",
    });
  }
  await expect(
    readPredictionResults(db, freshScope, actor, freshJob, { ...DEFAULT_RESULT_FILTERS, scenario: "BC" }),
  ).rejects.toMatchObject({
    code: fault === "not-ready" ? "PREDICTION_RESULTS_NOT_READY" : "PREDICTION_RESULTS_INCONSISTENT",
    status: 409,
  });
});
