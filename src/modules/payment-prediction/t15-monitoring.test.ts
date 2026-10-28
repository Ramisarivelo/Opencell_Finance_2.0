/** SYNTHETIC SQL fixtures only. Date is mocked exclusively inside this test file. */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { type PredictionRequest, PredictionRequestSchema } from "./contracts";
import { canonicalJson, PrivatePredictionArchives, sha256 } from "./private-archives";
import { collectReport, readReview, submitReview } from "./review";
import {
  configuredT15Protocol,
  readT15Monitoring,
  reconcileT15Run,
  registerT15,
  signT15Batch,
} from "./t15-monitoring";
import { SYNTHETIC_T15_PROTOCOL as protocol } from "./t15-synthetic.test-support";

const pg = new PGlite();
let db: Db;
const scope = "SYNTHETIC-T15-SCOPE",
  editor = { email: "editor@synthetic.example", role: "editor" as const },
  admin = { email: "admin@synthetic.example", role: "admin" as const },
  viewer = { email: "viewer@synthetic.example", role: "viewer" as const };
const archives = new PrivatePredictionArchives("SYNTHETIC", {
  SYNTHETIC: Buffer.alloc(32, 8).toString("base64"),
});
const dayPlus = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
type Fixture = { jobId: string; runId: string; request: PredictionRequest };
const closures: Fixture[] = [];
let late: Fixture, future: Fixture, early: Fixture, observed: Fixture, later: Fixture;
const batches: { id: string; reportHash: string }[] = [];
function configure() {
  vi.stubEnv("PAYMENT_PREDICTION_T15_PROTOCOL_JSON", JSON.stringify(protocol));
  vi.stubEnv("PAYMENT_PREDICTION_T15_PROTOCOL_SHA256", sha256(canonicalJson(protocol)));
  vi.stubEnv("PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256", "e".repeat(64));
}
async function make(
  closing: string,
  forecast: boolean,
  history: PredictionRequest["historicalInvoices"] = [],
  reviews: unknown[] = [],
  scopeId = scope,
): Promise<Fixture> {
  const runId = randomUUID(),
    jobId = randomUUID(),
    stamp = `${closing}T10:00:00.000Z`,
    invoiceDate = dayPlus(closing, 10),
    predicted = dayPlus(invoiceDate, 30);
  const attrs = {
    invoiceLineId: null,
    sourceKey: null,
    invoiceDate,
    billableCustomer: "SYNTHETIC Customer",
    shortCode: "SU",
    periodStartDate: null,
    periodEndDate: null,
    project: "SYNTHETIC Project",
    longCode: "SU-SYNTHETIC",
    revenueCategory: "License",
    revenueSubCategory: null,
    dueDate: predicted,
    paymentTerms: null,
  };
  const rows = forecast
    ? [0, 1].flatMap((n) =>
        ["Board Forecast", "Sales Funnels"].map((scenario) => ({
          ...attrs,
          clientId: `SYNTHETIC-CLIENT-${n}`,
          invoiceId: `SYNTHETIC-${closing}-INV${n}`,
          eventId: `SYNTHETIC-${closing}-EV${n}`,
          source: "Forecast",
          paymentStatus: "Unpaid",
          scenario,
          sourceExpectedPaymentDate: null,
          currency: "EUR",
          baseAmountExVat: scenario === "Board Forecast" ? "100.00" : "200.00",
        })),
      )
    : [];
  const hashes = { history: sha256(canonicalJson(history)), forecast: sha256(canonicalJson(rows)) };
  const versions = {
    contractVersion: "payment-prediction/1.0.0",
    modelVersion: "SYNTHETIC",
    rulesVersion: "SYNTHETIC",
    featureVersion: "SYNTHETIC",
  };
  const request = PredictionRequestSchema.parse({
    ...versions,
    runId,
    closingDate: closing,
    snapshots: {
      history: {
        sourceSnapshotId: `content:${hashes.history}`,
        sourceSha256: hashes.history,
        extractedAt: stamp,
      },
      forecast: {
        sourceSnapshotId: `content:${hashes.forecast}`,
        sourceSha256: hashes.forecast,
        extractedAt: stamp,
      },
    },
    historicalInvoices: history,
    forecastEvents: rows,
  });
  await db.insert(schema.predictionRun).values({
    id: runId,
    scopeId,
    createdBy: editor.email,
    createdAt: new Date(stamp),
    closingDate: closing,
    ...versions,
    identityVersion: "evt-v1",
    idempotencyKey: randomUUID(),
    preparedHash: sha256(canonicalJson(request)),
    state: "COMPLETED",
  });
  await db.insert(schema.predictionJob).values({
    id: jobId,
    preparedRunId: runId,
    scopeId,
    createdBy: editor.email,
    createdAt: new Date(stamp),
    finishedAt: new Date(`${closing}T11:00:00Z`),
    closingDate: closing,
    ...versions,
    identityVersion: "evt-v1",
    idempotencyKey: randomUUID(),
    state: "COMPLETED",
    progressCurrent: 5,
  });
  for (const [kind, value] of [
    ["request", request],
    ["quality_report", { reviews }],
    ["history_raw", history],
    ["forecast_raw", rows],
  ] as const) {
    const id = randomUUID(),
      sealed = archives.seal({ scopeId, runId, kind }, value);
    await db
      .insert(schema.predictionArchive)
      .values({ id, runId, kind, envelope: sealed.envelope, createdAt: new Date(stamp) });
    await db
      .insert(schema.predictionArchiveChunk)
      .values(sealed.chunks.map((ciphertext, seq) => ({ archiveId: id, seq, ciphertext })));
    if (kind === "history_raw" || kind === "forecast_raw") {
      const stream = kind === "history_raw" ? "history" : "forecast";
      await db.insert(schema.predictionSnapshot).values({
        id: randomUUID(),
        runId,
        kind: stream,
        archiveId: id,
        datasetId: "11111111-1111-4111-8111-111111111111",
        sourceSha256: hashes[stream],
        rowCount: stream === "history" ? history.length : rows.length,
        extractedAt: new Date(stamp),
        createdAt: new Date(stamp),
        provenance: { source: "SYNTHETIC" },
      });
    }
  }
  for (const r of request.forecastEvents) {
    await db
      .insert(schema.predictionEvent)
      .values({ runId, eventId: r.eventId, clientId: r.clientId, invoiceDate: r.invoiceDate, attributes: r })
      .onConflictDoNothing();
    await db.insert(schema.predictionEventScenario).values({
      runId,
      eventId: r.eventId,
      scenario: r.scenario,
      invoiceId: r.invoiceId,
      currency: r.currency,
      baseAmountExVat: r.baseAmountExVat,
    });
    await db.insert(schema.predictionResult).values({
      runId,
      eventId: r.eventId,
      scenario: r.scenario,
      predictedDatePaymentExpected: predicted,
      predictedDelayDays: 30,
      method: "CLIENT_MEDIAN",
      status: "ESTIMATED",
      reasonCodes: ["SYNTHETIC_ONLY"],
      historyInvoiceCount: 10,
      modelVersion: "SYNTHETIC",
      rulesVersion: "SYNTHETIC",
      createdAt: new Date(`${closing}T11:00:00Z`),
    });
  }
  return { runId, jobId, request };
}
function realInvoices(): PredictionRequest["historicalInvoices"] {
  return closures.flatMap((f) =>
    [...new Map(f.request.forecastEvents.map((r) => [r.eventId, r])).values()].map((r) => ({
      clientId: r.clientId,
      invoiceId: r.invoiceId as string,
      invoiceLineId: null,
      sourceKey: null,
      invoiceDate: r.invoiceDate,
      billableCustomer: r.billableCustomer,
      shortCode: r.shortCode,
      periodStartDate: r.periodStartDate,
      periodEndDate: r.periodEndDate,
      project: r.project,
      longCode: r.longCode,
      revenueCategory: r.revenueCategory,
      revenueSubCategory: r.revenueSubCategory,
      dueDate: r.dueDate,
      paymentTerms: null,
      source: "Pennylane" as const,
      paymentStatus: "Paid" as const,
      datePaid: dayPlus(r.invoiceDate, 30),
    })),
  );
}
const reconcile = (f: Fixture, obs = observed, requestId = randomUUID()) =>
  reconcileT15Run(
    db,
    scope,
    editor,
    f.jobId,
    { requestId, observationJobId: obs.jobId, links: [], acknowledgeNoPublication: true },
    archives,
  );
const sign = (
  f: Fixture,
  b: { id: string; reportHash: string },
  kind: "TECHNICAL" | "BUSINESS",
  actor = kind === "TECHNICAL" ? admin : editor,
  requestId = randomUUID(),
) =>
  signT15Batch(db, scope, actor, f.jobId, {
    requestId,
    batchId: b.id,
    reportHash: b.reportHash,
    kind,
    statement: "SYNTHETIC evidence checked for this report",
    acknowledgeNoPublication: true,
  });
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  configure();
  const typed = drizzle({ client: pg, schema, casing: "snake_case" });
  await migrate(typed, { migrationsFolder: "drizzle" });
  db = typed as unknown as Db;
  for (const closing of ["2026-10-31", "2026-11-30", "2026-12-31"]) {
    vi.setSystemTime(new Date(`${closing}T13:00:00Z`));
    const f = await make(closing, true);
    closures.push(f);
    await registerT15(db, scope, editor, f.jobId, { acknowledgeNoPublication: true }, archives);
  }
  late = await make("2026-09-30", true);
  vi.setSystemTime(new Date("2026-10-26T13:00:00Z"));
  await registerT15(db, scope, editor, late.jobId, { acknowledgeNoPublication: true }, archives);
  future = await make("2027-12-31", true);
  early = await make(
    "2026-11-30",
    false,
    realInvoices()
      .filter((h) => h.invoiceDate <= "2026-11-30")
      .map((h) => ({ ...h, paymentStatus: "Unpaid", datePaid: null })),
  );
  observed = await make("2027-06-30", false, realInvoices());
  later = await make("2027-07-31", false, realInvoices());
  vi.setSystemTime(new Date("2027-07-01T13:00:00Z"));
}, 30000);
afterAll(async () => {
  await pg.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
it("requires a pinned protocol rather than pretending that a copied guide was approved", async () => {
  vi.stubEnv("PAYMENT_PREDICTION_T15_PROTOCOL_JSON", "");
  vi.stubEnv("PAYMENT_PREDICTION_T15_PROTOCOL_SHA256", "");
  expect(configuredT15Protocol()).toBeNull();
  const state = await readT15Monitoring(db, scope, viewer, closures[0].jobId);
  expect(state.blockers).toContain("T15_PROTOCOL_REQUIRED");
  expect(state.threeConsecutiveClosuresReady).toBe(false);
  configure();
});
it("refuses modified protocol content", () => {
  vi.stubEnv("PAYMENT_PREDICTION_T15_PROTOCOL_SHA256", "b".repeat(64));
  expect(configuredT15Protocol).toThrow();
  configure();
});
it("keeps late registers as immutable replays and rejects a future closure", async () => {
  const state = await readT15Monitoring(db, scope, viewer, late.jobId);
  expect(state.register?.mode).toBe("REPLAY");
  expect(state.register?.engineManifestSha256).toBe("e".repeat(64));
  expect(state.register?.blockers).toContain("T15_LATE_REGISTER_REPLAY");
  await expect(
    registerT15(db, scope, editor, future.jobId, { acknowledgeNoPublication: true }, archives),
  ).rejects.toMatchObject({ code: "T15_BEFORE_CLOSING" });
  const before = (await db.select().from(schema.predictionT15Register)).length;
  await registerT15(db, scope, editor, closures[0].jobId, { acknowledgeNoPublication: true }, archives);
  expect((await db.select().from(schema.predictionT15Register)).length).toBe(before);
  await expect(
    db.update(schema.predictionT15Register).set({ mode: "PROSPECTIVE_CANDIDATE" }),
  ).rejects.toThrow();
});
it("denies viewers and other scopes and refuses the original run as its own observation", async () => {
  await expect(
    registerT15(db, scope, viewer, closures[0].jobId, { acknowledgeNoPublication: true }, archives),
  ).rejects.toMatchObject({ status: 403 });
  await expect(readT15Monitoring(db, "OTHER", editor, closures[0].jobId)).rejects.toMatchObject({
    status: 404,
  });
  await expect(reconcile(closures[0], closures[0])).rejects.toMatchObject({
    code: "T15_OBSERVATION_NOT_LATER",
  });
});
it("records actual open invoices separately and never signs an immature batch", async () => {
  const b = await reconcile(closures[0], early);
  const summary = b.summary as { maeDays: number | null; blockers: string[] };
  expect(summary.maeDays).toBeNull();
  expect(summary.blockers).toContain("T15_EVENTS_IMMATURE");
  await expect(sign(closures[0], b, "TECHNICAL")).rejects.toMatchObject({ code: "T15_BATCH_BLOCKED" });
});
it("archives qualified observations for each event once and preserves all original predictions", async () => {
  const before = JSON.stringify((await collectReport(db, scope, viewer, closures[0].jobId)).rows);
  for (const f of closures) batches.push(await reconcile(f));
  const view = await readT15Monitoring(db, scope, viewer, closures[0].jobId, 20, 25);
  expect(view.pagination).toMatchObject({ page: 1, totalRows: 2, totalPages: 1 });
  expect(view.rows).toHaveLength(2);
  expect(view.latestBatch?.summary).toMatchObject({
    events: 2,
    qualifiedPaid: 2,
    maeDays: 0,
    biasDays: 0,
    publicationAuthorized: false,
    reliabilityValidated: false,
  });
  expect(
    view.rows.every(
      (r) => r.status === "MATCHED_PAID" && r.observedPaidDate === r.predictedDatePaymentExpected,
    ),
  ).toBe(true);
  expect(JSON.stringify((await collectReport(db, scope, viewer, closures[0].jobId)).rows)).toBe(before);
  const [stored] = await db
    .select()
    .from(schema.predictionT15Batch)
    .where(eq(schema.predictionT15Batch.id, batches[0].id));
  const [archive] = await db
    .select()
    .from(schema.predictionArchive)
    .where(eq(schema.predictionArchive.id, stored.archiveId));
  const chunks = await db
    .select()
    .from(schema.predictionArchiveChunk)
    .where(eq(schema.predictionArchiveChunk.archiveId, archive.id))
    .orderBy(schema.predictionArchiveChunk.seq);
  const decoded = archives.open(
    { scopeId: scope, runId: closures[0].runId, kind: `t15-reconciliation:${stored.id}` },
    archive.envelope,
    chunks.map((c) => c.ciphertext),
  ) as { reportHash: string; rows: unknown[] };
  expect(decoded.reportHash).toBe(stored.reportHash);
  expect(decoded.rows).toHaveLength(2);
});
it("deduplicates the same reconciliation even with a new request key", async () => {
  const key = randomUUID(),
    first = await reconcile(closures[0], observed, key),
    second = await reconcile(closures[0], observed, key);
  expect(first.id).toBe(batches[0].id);
  expect(second.id).toBe(first.id);
  const other = await reconcile(closures[0], observed);
  expect(other.id).toBe(first.id);
  // The original key is tested on a new content batch later; exact request reuse never overwrites observations.
});
it("rejects technical signing by an editor and requires INT08 and distinct signers", async () => {
  const f = closures[0],
    b = batches[0];
  await expect(sign(f, b, "TECHNICAL", editor)).rejects.toMatchObject({ status: 403 });
  await sign(f, b, "TECHNICAL");
  await expect(sign(f, b, "BUSINESS", admin)).rejects.toMatchObject({
    code: "T15_DISTINCT_SIGNERS_REQUIRED",
  });
  await expect(sign(f, b, "BUSINESS")).rejects.toMatchObject({ code: "T15_REPORT_REVIEW_REQUIRED" });
});
it("requires three signed, mature consecutive closures but never grants reliability or publication", async () => {
  for (let i = 0; i < closures.length; i++) {
    const f = closures[i],
      b = batches[i],
      review = await readReview(db, scope, editor, f.jobId);
    await submitReview(db, scope, editor, f.jobId, {
      requestId: randomUUID(),
      expectedReviewId: null,
      evidenceHash: review.evidenceHash,
      decision: "APPROVED",
      reason: "SYNTHETIC reviewed frozen report",
      acknowledgeNoPublication: true,
    });
    if (i > 0) await sign(f, b, "TECHNICAL");
    await sign(f, b, "BUSINESS");
  }
  const state = await readT15Monitoring(db, scope, viewer, closures[0].jobId);
  expect(state.signedMatureClosures).toBe(3);
  expect(state.threeConsecutiveClosuresReady).toBe(true);
  expect(state.reliabilityValidated).toBe(false);
  expect(state.publicationAuthorized).toBe(false);
  expect(state.blockers).toEqual(
    expect.arrayContaining(["INT04_APPROVAL_PENDING", "INT05_TARGET_VALIDATION_PENDING"]),
  );
});
it("rolls back a new observation batch when its audit fails", async () => {
  vi.setSystemTime(new Date("2027-08-01T13:00:00Z"));
  const before = (await db.select().from(schema.predictionT15Batch)).length;
  await pg.exec(
    `CREATE FUNCTION t15_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE'; END $$; CREATE TRIGGER t15_fail BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION t15_fail();`,
  );
  try {
    await expect(reconcile(closures[0], later)).rejects.toThrow();
  } finally {
    await pg.exec("DROP TRIGGER t15_fail ON audit_log");
  }
  expect((await db.select().from(schema.predictionT15Batch)).length).toBe(before);
});
it("requires fresh signatures for a later observation and keeps older evidence", async () => {
  const requestId = randomUUID(),
    next = await reconcile(closures[0], later, requestId);
  expect(next.id).not.toBe(batches[0].id);
  await expect(
    reconcileT15Run(
      db,
      scope,
      editor,
      closures[0].jobId,
      { requestId, observationJobId: observed.jobId, links: [], acknowledgeNoPublication: true },
      archives,
    ),
  ).rejects.toMatchObject({ code: "T15_IDEMPOTENCY_CONFLICT" });
  const state = await readT15Monitoring(db, scope, viewer, closures[0].jobId);
  expect(state.latestBatch?.signatures).toHaveLength(0);
  expect(state.signedMatureClosures).toBe(2);
  expect(state.threeConsecutiveClosuresReady).toBe(false);
  expect((await db.select().from(schema.predictionT15Signature)).length).toBe(6);
  await expect(db.delete(schema.predictionT15Batch)).rejects.toThrow();
  await expect(
    db.update(schema.predictionObservation).set({ observedPaidDate: "2020-01-01" }),
  ).rejects.toThrow();
  await expect(db.delete(schema.predictionT15Signature)).rejects.toThrow();
});
it("binds a content-reuse request key to its original payload", async () => {
  const requestId = randomUUID();
  await reconcile(closures[1], observed, requestId);
  await expect(
    reconcileT15Run(
      db,
      scope,
      editor,
      closures[1].jobId,
      { requestId, observationJobId: later.jobId, links: [], acknowledgeNoPublication: true },
      archives,
    ),
  ).rejects.toMatchObject({ code: "T15_IDEMPOTENCY_CONFLICT" });
});
it("keeps quarantined observation history blocked instead of inventing complete labels", async () => {
  const quarantined = await make("2027-08-31", false, realInvoices(), [
    { stream: "history", code: "SYNTHETIC_QUARANTINE" },
  ]);
  vi.setSystemTime(new Date("2027-09-01T13:00:00Z"));
  const b = await reconcile(closures[0], quarantined);
  expect((b.summary as { blockers: string[] }).blockers).toContain("T15_OBSERVATION_HISTORY_REVIEW");
  await expect(sign(closures[0], b, "TECHNICAL")).rejects.toMatchObject({ code: "T15_BATCH_BLOCKED" });
});
it("retains attestations but stops counting a closure if its INT08 report is later rejected", async () => {
  const f = closures[1],
    review = await readReview(db, scope, editor, f.jobId);
  await submitReview(db, scope, editor, f.jobId, {
    requestId: randomUUID(),
    expectedReviewId: review.latest?.id ?? null,
    evidenceHash: review.evidenceHash,
    decision: "REJECTED",
    reason: "SYNTHETIC business review withdrawn",
    acknowledgeNoPublication: true,
  });
  const state = await readT15Monitoring(db, scope, viewer, f.jobId);
  expect(state.signedMatureClosures).toBe(1);
  expect((await db.select().from(schema.predictionT15Signature)).length).toBe(6);
});
it("rolls back register and encrypted register archive together if audit insertion fails", async () => {
  const f = await make("2027-04-30", true),
    before = (await db.select().from(schema.predictionArchive)).length;
  await pg.exec(
    "CREATE TRIGGER t15_fail BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION t15_fail();",
  );
  try {
    await expect(
      registerT15(db, scope, editor, f.jobId, { acknowledgeNoPublication: true }, archives),
    ).rejects.toThrow();
  } finally {
    await pg.exec("DROP TRIGGER t15_fail ON audit_log");
  }
  expect(
    (
      await db
        .select()
        .from(schema.predictionT15Register)
        .where(eq(schema.predictionT15Register.runId, f.runId))
    ).length,
  ).toBe(0);
  expect((await db.select().from(schema.predictionArchive)).length).toBe(before);
});
it("applies the same append-only guards on fresh local schema pushes and versioned migrations", async () => {
  const { pushLocalSchema } = await import("@/lib/db");
  const local = new PGlite();
  try {
    await pushLocalSchema(drizzle({ client: local, schema, casing: "snake_case" }));
    const { rows } = await local.query<{ event_object_table: string }>(
      "SELECT DISTINCT event_object_table FROM information_schema.triggers WHERE trigger_name='prediction_frozen' AND event_object_table IN ('prediction_review','prediction_t15_register','prediction_t15_batch','prediction_t15_signature') ORDER BY event_object_table",
    );
    expect(rows.map((r) => r.event_object_table)).toEqual([
      "prediction_review",
      "prediction_t15_batch",
      "prediction_t15_register",
      "prediction_t15_signature",
    ]);
  } finally {
    await local.close();
  }
}, 30000);
it("orders later same-date revisions by the database sequence, not timestamp or random UUID", async () => {
  const source = await make("2027-08-31", false, realInvoices());
  const next = await reconcile(closures[0], source);
  const state = await readT15Monitoring(db, scope, viewer, closures[0].jobId);
  expect(state.latestBatch?.id).toBe(next.id);
  expect(state.latestBatch?.summary.blockers).not.toContain("T15_OBSERVATION_HISTORY_REVIEW");
});
