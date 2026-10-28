import "server-only";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { auditLog, predictionArchive, predictionArchiveChunk, predictionSnapshot } from "@/lib/db/schema";
import { PredictionJobError } from "./errors";
import { buildPredictionWorkbook } from "./export/workbook";
import { type PrivatePredictionArchives, sha256 } from "./private-archives";
import type { ResultFilters } from "./results-contracts";
import { collectReport, reportHash, reviewStateFor } from "./review";
import type { PredictionPrincipal } from "./service";
/** Draft download only; even APPROVED human reviews never grant publication. */
export async function exportPredictionReport(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  jobId: string,
  filters: ResultFilters,
  archives: PrivatePredictionArchives,
) {
  const report = await collectReport(db, scope, actor, jobId, filters);
  const review = await reviewStateFor(db, jobId, report.page.runId, reportHash(report));
  // Review evidence covers the entire run; filtered export has its own content hash.
  const evidenceHash = reportHash(report),
    exportId = randomUUID(),
    exportedAt = new Date().toISOString();
  const sources = await db
    .select({
      kind: predictionSnapshot.kind,
      sourceSha256: predictionSnapshot.sourceSha256,
      rowCount: predictionSnapshot.rowCount,
      extractedAt: predictionSnapshot.extractedAt,
    })
    .from(predictionSnapshot)
    .where(eq(predictionSnapshot.runId, report.page.runId));
  const bytes = await buildPredictionWorkbook(report, review, {
    exportId,
    exportedAt,
    exportedBy: actor.email,
    contentHash: evidenceHash,
    sources: sources.map((s) => ({ ...s, extractedAt: s.extractedAt.toISOString() })),
  });
  if (bytes.length > 3_500_000)
    throw new PredictionJobError(
      "PREDICTION_REPORT_TOO_LARGE",
      "Export trop volumineux ; affinez les filtres.",
      413,
    );
  const hash = sha256(bytes),
    kind = `export:${exportId}`,
    runId = report.page.runId;
  const sealed = archives.seal(
    { scopeId: scope, runId, kind },
    { format: "xlsx-base64", fileSha256: hash, base64: bytes.toString("base64") },
  );
  await db.transaction(async (tx) => {
    await tx.insert(predictionArchive).values({ id: exportId, runId, kind, envelope: sealed.envelope });
    for (let seq = 0; seq < sealed.chunks.length; seq++)
      await tx
        .insert(predictionArchiveChunk)
        .values({ archiveId: exportId, seq, ciphertext: sealed.chunks[seq] });
    await tx.insert(auditLog).values({
      actor: actor.email,
      module: "payment-prediction",
      action: "report.export.prepared",
      entity: "prediction_run",
      entityId: runId,
      after: {
        scopeId: scope,
        jobId,
        exportId,
        exportedAt,
        fileSha256: hash,
        contentHash: evidenceHash,
        rows: report.rows.length,
        filters: report.page.filters,
        reviewId: review.latest?.id ?? null,
        publicationAuthorized: false,
      },
    });
  });
  return {
    bytes,
    exportId,
    sha256: hash,
    filename: `forecast-brouillon-${report.page.closingDate}-${exportId}.xlsx`,
  };
}
