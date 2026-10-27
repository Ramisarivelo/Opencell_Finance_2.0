/** All fixtures are synthetic. No real model, payment or extraction is used. */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { readWorkbook } from "@/lib/excel/workbook";
import { safeText } from "./export/workbook";
import { PrivatePredictionArchives, sha256 } from "./private-archives";
import { exportPredictionReport } from "./report-export";
import { DEFAULT_RESULT_FILTERS } from "./results-contracts";
import { readReview, submitReview } from "./review";
import { ReviewInputSchema } from "./review-contracts";

const pg = new PGlite();
let db: Db;
const scope = "SYNTHETIC-INT08",
  jobId = randomUUID(),
  runId = randomUUID();
const editor = { email: "editor@synthetic.example", role: "editor" as const },
  viewer = { email: "viewer@synthetic.example", role: "viewer" as const };
const archives = new PrivatePredictionArchives("test", { test: Buffer.alloc(32, 1).toString("base64") });
beforeAll(async () => {
  const typed = drizzle({ client: pg, schema, casing: "snake_case" });
  await migrate(typed, { migrationsFolder: "drizzle" });
  db = typed as unknown as Db;
  const versions = {
    contractVersion: "payment-prediction/1.0.0",
    modelVersion: "SYNTHETIC",
    rulesVersion: "SYNTHETIC",
    featureVersion: "SYNTHETIC",
    identityVersion: "evt-v1",
  };
  await db.insert(schema.predictionRun).values({
    id: runId,
    scopeId: scope,
    createdBy: editor.email,
    closingDate: "2026-09-30",
    ...versions,
    idempotencyKey: randomUUID(),
    preparedHash: "a".repeat(64),
    state: "COMPLETED",
  });
  await db.insert(schema.predictionJob).values({
    id: jobId,
    preparedRunId: runId,
    scopeId: scope,
    createdBy: editor.email,
    closingDate: "2026-09-30",
    ...versions,
    idempotencyKey: randomUUID(),
    state: "COMPLETED",
    progressCurrent: 5,
  });
  for (let n = 0; n < 55; n++) {
    const eventId = `SYNTHETIC-${String(n).padStart(3, "0")}`;
    await db.insert(schema.predictionEvent).values({
      runId,
      eventId,
      clientId: "SYNTHETIC-CLIENT",
      invoiceDate: "2026-10-15",
      attributes: {
        billableCustomer: n === 0 ? '=HYPERLINK("evil")' : "SYNTHETIC Customer",
        project: "SYNTHETIC Project",
        longCode: "SU-TEST",
        dueDate: "2026-11-15",
      },
    });
    for (const scenario of ["Board Forecast", "Sales Funnels"]) {
      await db.insert(schema.predictionEventScenario).values({
        runId,
        eventId,
        scenario,
        currency: "EUR",
        baseAmountExVat: n === 1 ? null : n === 2 ? "1234567890123456.78" : "100.00",
        sourceExpectedPaymentDate: "2026-11-01",
      });
      await db.insert(schema.predictionResult).values({
        runId,
        eventId,
        scenario,
        predictedDatePaymentExpected: n === 1 ? null : "2026-11-14",
        predictedDelayDays: n === 1 ? null : 30,
        method: n === 1 ? null : "CLIENT_MEDIAN",
        status: n === 1 ? "REVIEW" : "ESTIMATED",
        sourceExpectedPaymentDate: "2026-11-01",
        reasonCodes: ["SYNTHETIC"],
        historyInvoiceCount: 10,
        modelVersion: "SYNTHETIC",
        rulesVersion: "SYNTHETIC",
      });
    }
  }
}, 30000);
afterAll(() => pg.close());
const input = async () => {
  const s = await readReview(db, scope, viewer, jobId);
  return {
    requestId: randomUUID(),
    expectedReviewId: s.latest?.id ?? null,
    evidenceHash: s.evidenceHash,
    decision: "APPROVED" as const,
    reason: "SYNTHETIC report reviewed only",
    acknowledgeNoPublication: true as const,
  };
};
it("starts pending, binds the canonical run and exposes no paid date", async () => {
  const s = await readReview(db, scope, viewer, jobId);
  expect(s.status).toBe("PENDING");
  expect(s.runId).toBe(runId);
  expect(s.publicationAuthorized).toBe(false);
  expect(JSON.stringify(s)).not.toMatch(/paidDate|Date paid/);
});
it("denies viewer submission and other scopes before audit insertion", async () => {
  await expect(submitReview(db, scope, viewer, jobId, await input())).rejects.toMatchObject({ status: 403 });
  await expect(readReview(db, "OTHER", editor, jobId)).rejects.toMatchObject({ status: 404 });
});
it("records a human decision once, preserves outputs and never authorizes publication", async () => {
  const body = await input();
  const first = await submitReview(db, scope, editor, jobId, body);
  const second = await submitReview(db, scope, editor, jobId, body);
  expect(second.latest?.id).toBe(first.latest?.id);
  expect(second.status).toBe("APPROVED");
  expect(second.latest?.actor).toBe(editor.email);
  expect((await db.select().from(schema.predictionReview)).length).toBe(1);
  const run = (await db.select().from(schema.predictionRun))[0];
  expect(run.publicationAuthorized).toBe(false);
  expect((await db.select().from(schema.predictionResult)).length).toBe(110);
  const audits = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "report.review"));
  expect(audits).toHaveLength(1);
});
it("rejects stale revisions and request keys reused with another payload", async () => {
  const body = await input();
  await submitReview(db, scope, editor, jobId, body);
  await expect(
    submitReview(db, scope, editor, jobId, { ...body, reason: "A different synthetic reason" }),
  ).rejects.toMatchObject({ code: "PREDICTION_REVIEW_CONFLICT" });
  await expect(
    submitReview(db, scope, editor, jobId, { ...body, requestId: randomUUID() }),
  ).rejects.toMatchObject({ code: "PREDICTION_REVIEW_STALE" });
  await expect(
    submitReview(db, scope, editor, jobId, { ...(await input()), evidenceHash: "b".repeat(64) }),
  ).rejects.toMatchObject({ code: "PREDICTION_REVIEW_STALE" });
});
it("retains a rejected successor and prevents mutation or deletion in SQL", async () => {
  const before = await readReview(db, scope, viewer, jobId);
  const next = await submitReview(db, scope, editor, jobId, { ...(await input()), decision: "REJECTED" });
  expect(next.latest?.previousReviewId).toBe(before.latest?.id);
  expect(next.status).toBe("REJECTED");
  await expect(db.update(schema.predictionReview).set({ decision: "APPROVED" })).rejects.toThrow();
  await expect(db.delete(schema.predictionReview)).rejects.toThrow();
});
it("rolls the decision back if audit insertion fails", async () => {
  const before = (await db.select().from(schema.predictionReview)).length;
  await pg.exec(
    `CREATE FUNCTION int08_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_FAILURE'; END $$; CREATE TRIGGER int08_fail BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION int08_fail_audit();`,
  );
  try {
    await expect(submitReview(db, scope, editor, jobId, await input())).rejects.toThrow();
  } finally {
    await pg.exec("DROP TRIGGER int08_fail ON audit_log");
  }
  expect((await db.select().from(schema.predictionReview)).length).toBe(before);
});
it("exports all matching rows rather than the visible page and archives the exact bytes", async () => {
  const out = await exportPredictionReport(
    db,
    scope,
    viewer,
    jobId,
    { ...DEFAULT_RESULT_FILTERS, page: 2, pageSize: 25 },
    archives,
  );
  expect(out.sha256).toBe(sha256(out.bytes));
  expect(out.filename).toMatch(/^forecast-brouillon-/);
  const wb = await readWorkbook(new Uint8Array(out.bytes).buffer);
  expect(wb.worksheets.map((s) => s.name)).toEqual(["Résultats", "Exceptions", "Traçabilité"]);
  const sheet = wb.getWorksheet("Résultats");
  if (!sheet) throw new Error("Missing results sheet");
  expect(sheet.rowCount).toBe(111);
  expect(wb.getWorksheet("Exceptions")?.rowCount).toBe(3);
  expect(sheet.getCell(2, 3).value).toBe('\'=HYPERLINK("evil")');
  expect(sheet.getCell(2, 3).type).toBe(3);
  expect(sheet.getCell(2, 11).value).toEqual(new Date("2026-11-14T00:00:00.000Z"));
  expect(sheet.getCell(2, 10).value).toEqual(new Date("2026-11-01T00:00:00.000Z"));
  expect(sheet.getCell(4, 11).value).toBeNull();
  expect(sheet.getCell(4, 17).value).toBeNull();
  expect(sheet.getCell(2, 20).value).toBeNull();
  expect(sheet.getCell(6, 17).value).toBe("1234567890123456.78");
  for (const s of wb.worksheets)
    s.eachRow((r) =>
      r.eachCell((c) => {
        expect(c.type).not.toBe(6);
        expect(typeof c.value === "object" && c.value !== null && "hyperlink" in c.value).toBe(false);
      }),
    );
  const saved = (
    await db.select().from(schema.predictionArchive).where(eq(schema.predictionArchive.id, out.exportId))
  )[0];
  const chunks = await db
    .select()
    .from(schema.predictionArchiveChunk)
    .where(eq(schema.predictionArchiveChunk.archiveId, out.exportId))
    .orderBy(schema.predictionArchiveChunk.seq);
  const decoded = archives.open(
    { scopeId: scope, runId, kind: `export:${out.exportId}` },
    saved.envelope,
    chunks.map((c) => c.ciphertext),
  ) as { base64: string; fileSha256: string };
  expect(Buffer.from(decoded.base64, "base64")).toEqual(out.bytes);
  expect(decoded.fileSha256).toBe(out.sha256);
  const log = (
    await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "report.export.prepared"))
  )[0];
  expect(log.after).toMatchObject({ fileSha256: out.sha256, rows: 110, publicationAuthorized: false });
}, 30000);
it("exports BC only without converting the original scenario names", async () => {
  const out = await exportPredictionReport(
    db,
    scope,
    editor,
    jobId,
    { ...DEFAULT_RESULT_FILTERS, scenario: "BC" },
    archives,
  );
  const wb = await readWorkbook(new Uint8Array(out.bytes).buffer);
  const sheet = wb.getWorksheet("Résultats");
  if (!sheet) throw new Error("Missing results sheet");
  expect(sheet.rowCount).toBe(56);
  expect(sheet.getCell(2, 6).value).toBe("Board Forecast");
});
it("refuses unknown scope export without creating an archive", async () => {
  const before = await db.select().from(schema.predictionArchive);
  await expect(
    exportPredictionReport(db, "OTHER", viewer, jobId, DEFAULT_RESULT_FILTERS, archives),
  ).rejects.toMatchObject({ status: 404 });
  expect((await db.select().from(schema.predictionArchive)).length).toBe(before.length);
});
it.each(["=1+1", " @evil", "-CMD", "\t+SUM(A1)"])("neutralizes formula-like text %s", (v) =>
  expect(safeText(v)).toBe(`'${v}`));
it.each([
  { reason: "short" },
  { acknowledgeNoPublication: false },
  { manualExpectedPaymentDate: "2026-11-15" },
  { decision: "PUBLISHED" },
])("rejects invalid or unauthorized review input %j", async (change) =>
  expect(ReviewInputSchema.safeParse({ ...(await input()), ...change }).success).toBe(false));
it("keeps the ordered chain beyond the 20 visible decisions", async () => {
  for (let i = 0; i < 21; i++)
    await submitReview(db, scope, editor, jobId, {
      ...(await input()),
      reason: `SYNTHETIC sequence ${i}`,
      decision: i % 2 ? "REJECTED" : "APPROVED",
    });
  const state = await readReview(db, scope, viewer, jobId);
  expect(state.history).toHaveLength(20);
  expect(state.historyTruncated).toBe(true);
  expect(state.latest?.reason).toBe("SYNTHETIC sequence 20");
  expect(state.history.every((r, i) => i === 19 || r.previousReviewId === state.history[i + 1].id)).toBe(
    true,
  );
}, 30000);
it("does not persist an export archive if its audit cannot be written", async () => {
  const before = (await db.select().from(schema.predictionArchive)).length;
  await pg.exec(
    `CREATE TRIGGER int08_fail BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION int08_fail_audit();`,
  );
  try {
    await expect(
      exportPredictionReport(db, scope, viewer, jobId, DEFAULT_RESULT_FILTERS, archives),
    ).rejects.toThrow();
  } finally {
    await pg.exec("DROP TRIGGER int08_fail ON audit_log");
  }
  expect((await db.select().from(schema.predictionArchive)).length).toBe(before);
});
