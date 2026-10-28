import "server-only";
import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { hasRole } from "@/lib/core/roles";
import type { Db } from "@/lib/db";
import { auditLog, predictionReview, predictionRun } from "@/lib/db/schema";
import { PredictionJobError } from "./errors";
import { canonicalJson, sha256 } from "./private-archives";
import { readPredictionResults } from "./results";
import { DEFAULT_RESULT_FILTERS, type ResultFilters } from "./results-contracts";
import { type ReviewInput, ReviewInputSchema, ReviewStateSchema } from "./review-contracts";
import type { PredictionPrincipal } from "./service";

export const MAX_REPORT_ROWS = 10_000;
/** Frozen rows make separate read transactions safe. No partial report is accepted. */
export async function collectReport(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  jobId: string,
  filters: ResultFilters = DEFAULT_RESULT_FILTERS,
) {
  const first = await readPredictionResults(db, scope, actor, jobId, { ...filters, page: 1, pageSize: 100 });
  if (first.pagination.totalRows > MAX_REPORT_ROWS)
    throw new PredictionJobError(
      "PREDICTION_REPORT_TOO_LARGE",
      "Rapport trop volumineux ; affinez les filtres pour l'export.",
      413,
    );
  const rows = [...first.rows];
  let bytes = Buffer.byteLength(JSON.stringify(rows));
  const checkSize = () => {
    if (bytes > 16_000_000)
      throw new PredictionJobError("PREDICTION_REPORT_TOO_LARGE", "Rapport trop volumineux.", 413);
  };
  checkSize();
  for (let page = 2; page <= first.pagination.totalPages; page++) {
    const next = await readPredictionResults(db, scope, actor, jobId, { ...filters, page, pageSize: 100 });
    if (next.runId !== first.runId || next.pagination.totalRows !== first.pagination.totalRows)
      throw new PredictionJobError("PREDICTION_RESULTS_INCONSISTENT", "Rapport modifié.", 409);
    bytes += Buffer.byteLength(JSON.stringify(next.rows));
    checkSize();
    rows.push(...next.rows);
  }
  if (rows.length !== first.pagination.totalRows)
    throw new PredictionJobError("PREDICTION_RESULTS_INCONSISTENT", "Rapport incomplet.", 409);
  return { page: first, rows };
}
export type CollectedReport = Awaited<ReturnType<typeof collectReport>>;
export function reportHash(report: CollectedReport) {
  const p = report.page;
  return sha256(
    canonicalJson({
      runId: p.runId,
      closingDate: p.closingDate,
      modelVersion: p.modelVersion,
      rulesVersion: p.rulesVersion,
      featureVersion: p.featureVersion,
      rows: report.rows,
    }),
  );
}
export async function reviewStateFor(db: Db, jobId: string, runId: string, evidenceHash: string) {
  const [tip] = await db
    .select()
    .from(predictionReview)
    .where(
      sql`${predictionReview.runId} = ${runId} AND NOT EXISTS (SELECT 1 FROM prediction_review successor WHERE successor.previous_review_id = ${predictionReview.id})`,
    )
    .limit(1);
  const stored: (typeof predictionReview.$inferSelect)[] = [];
  let cursor = tip;
  while (cursor && stored.length < 21) {
    stored.push(cursor);
    const previousId: string | null = cursor.previousReviewId;
    if (!previousId) break;
    const [parent] = await db
      .select()
      .from(predictionReview)
      .where(sql`${predictionReview.id} = ${previousId} AND ${predictionReview.runId} = ${runId}`)
      .limit(1);
    if (!parent || stored.some((r) => r.id === parent.id))
      throw new PredictionJobError("PREDICTION_RESULTS_INCONSISTENT", "Historique de revue invalide.", 409);
    cursor = parent;
  }
  const toDto = (r: typeof predictionReview.$inferSelect) => ({
    id: r.id,
    actor: r.actor,
    decision: r.decision,
    reason: r.reason,
    evidenceHash: r.evidenceHash,
    previousReviewId: r.previousReviewId,
    createdAt: r.createdAt.toISOString(),
  });
  return ReviewStateSchema.parse({
    jobId,
    runId,
    evidenceHash,
    status: tip?.decision ?? "PENDING",
    latest: tip ? toDto(tip) : null,
    history: stored.slice(0, 20).map(toDto),
    historyTruncated: stored.length > 20,
    publicationAuthorized: false,
  });
}
export async function readReview(db: Db, scope: string, actor: PredictionPrincipal, jobId: string) {
  const report = await collectReport(db, scope, actor, jobId);
  return reviewStateFor(db, jobId, report.page.runId, reportHash(report));
}
export async function submitReview(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  jobId: string,
  value: ReviewInput,
) {
  if (!hasRole(actor.role, "editor"))
    throw new PredictionJobError("PREDICTION_ACCESS_DENIED", "Éditeur requis.", 403);
  const input = ReviewInputSchema.parse(value);
  const report = await collectReport(db, scope, actor, jobId);
  const evidenceHash = reportHash(report),
    runId = report.page.runId;
  if (input.evidenceHash !== evidenceHash)
    throw new PredictionJobError("PREDICTION_REVIEW_STALE", "Recharger la revue.", 409);
  const payloadHash = sha256(canonicalJson({ actor: actor.email, ...input }));
  await db.transaction(async (tx) => {
    // Serializes concurrent decisions for this canonical run (including multiple job aliases).
    await tx
      .select({ id: predictionRun.id })
      .from(predictionRun)
      .where(eq(predictionRun.id, runId))
      .for("update");
    const existing = await tx
      .select()
      .from(predictionReview)
      .where(eq(predictionReview.runId, runId))
      .orderBy(asc(predictionReview.createdAt));
    const reused = existing.find((r) => r.requestId === input.requestId);
    if (reused) {
      if (reused.payloadHash !== payloadHash)
        throw new PredictionJobError("PREDICTION_REVIEW_CONFLICT", "Clé déjà utilisée.", 409);
      return;
    }
    const previous = new Set(existing.map((r) => r.previousReviewId));
    const latest = existing.find((r) => !previous.has(r.id)) ?? null;
    if ((latest?.id ?? null) !== input.expectedReviewId)
      throw new PredictionJobError("PREDICTION_REVIEW_STALE", "Une autre revue a été enregistrée.", 409);
    const id = randomUUID();
    await tx.insert(predictionReview).values({
      id,
      runId,
      requestId: input.requestId,
      actor: actor.email,
      decision: input.decision,
      reason: input.reason,
      evidenceHash,
      payloadHash,
      previousReviewId: latest?.id ?? null,
    });
    await tx.insert(auditLog).values({
      actor: actor.email,
      module: "payment-prediction",
      action: "report.review",
      entity: "prediction_run",
      entityId: runId,
      after: {
        scopeId: scope,
        jobId,
        reviewId: id,
        decision: input.decision,
        evidenceHash,
        publicationAuthorized: false,
      },
    });
  });
  return reviewStateFor(db, jobId, runId, evidenceHash);
}
