import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { hasRole } from "@/lib/core/roles";
import type { Db } from "@/lib/db";
import {
  auditLog,
  predictionArchive,
  predictionArchiveChunk,
  predictionObservation,
  predictionRun,
  predictionSnapshot,
  predictionT15Batch,
  predictionT15Register,
  predictionT15Signature,
} from "@/lib/db/schema";
import { PredictionJobError } from "./errors";
import { PredictionJobRepository } from "./job-repository";
import { canonicalJson, type PrivatePredictionArchives, sha256 } from "./private-archives";
import { loadArchivedRequest } from "./repository";
import { collectReport, reportHash, reviewStateFor } from "./review";
import type { PredictionPrincipal } from "./service";
import {
  MonitoringViewSchema,
  ObservationRowSchema,
  type ReconcileInput,
  ReconcileInputSchema,
  RegisterInputSchema,
  type SignatureInput,
  SignatureInputSchema,
  type T15Protocol,
  T15ProtocolSchema,
  T15SummarySchema,
} from "./t15-contracts";
import { reconcileT15, threeConsecutiveClosures } from "./t15-engine";

function deny(code: string, status = 409): never {
  throw new PredictionJobError(code, "Contrôle T15 non satisfait.", status);
}
function authorize(actor: PredictionPrincipal, role: "viewer" | "editor" | "admin") {
  if (!hasRole(actor.role, role)) deny("PREDICTION_ACCESS_DENIED", 403);
}
/** Protocol values must be provisioned from approved evidence, never inferred from observed outcomes. */
export function configuredT15Protocol(): { value: T15Protocol; hash: string } | null {
  if (
    !process.env.PAYMENT_PREDICTION_T15_PROTOCOL_JSON &&
    !process.env.PAYMENT_PREDICTION_T15_PROTOCOL_SHA256
  )
    return null;
  try {
    const value = T15ProtocolSchema.parse(JSON.parse(process.env.PAYMENT_PREDICTION_T15_PROTOCOL_JSON ?? ""));
    const hash = sha256(canonicalJson(value));
    if (hash !== process.env.PAYMENT_PREDICTION_T15_PROTOCOL_SHA256) throw new Error("hash");
    return { value, hash };
  } catch {
    throw new PredictionJobError(
      "T15_PROTOCOL_CONFIGURATION_INVALID",
      "Protocole absent ou empreinte incorrecte.",
      503,
    );
  }
}
async function context(db: Db, scope: string, actor: PredictionPrincipal, jobId: string) {
  authorize(actor, "viewer");
  const job = await new PredictionJobRepository(db, scope).get(jobId);
  if (job.state !== "COMPLETED") deny("PREDICTION_RESULTS_NOT_READY");
  const runId = job.preparedRunId ?? job.id;
  const [run] = await db
    .select()
    .from(predictionRun)
    .where(and(eq(predictionRun.id, runId), eq(predictionRun.scopeId, scope)));
  if (!run || run.publicationAuthorized) deny("PREDICTION_RESULTS_INCONSISTENT");
  return { job, run, runId };
}
async function archiveValue(
  db: Db,
  archives: PrivatePredictionArchives,
  scope: string,
  runId: string,
  kind: string,
) {
  const [record] = await db
    .select()
    .from(predictionArchive)
    .where(and(eq(predictionArchive.runId, runId), eq(predictionArchive.kind, kind)));
  if (!record) deny("T15_SOURCE_EVIDENCE_MISSING");
  const chunks = await db
    .select()
    .from(predictionArchiveChunk)
    .where(eq(predictionArchiveChunk.archiveId, record.id))
    .orderBy(asc(predictionArchiveChunk.seq));
  if (chunks.some((r, i) => r.seq !== i)) deny("T15_SOURCE_EVIDENCE_INVALID");
  return archives.open(
    { scopeId: scope, runId, kind },
    record.envelope,
    chunks.map((r) => r.ciphertext),
  );
}
async function archiveIn(
  tx: Db,
  archives: PrivatePredictionArchives,
  scope: string,
  runId: string,
  id: string,
  kind: string,
  value: unknown,
) {
  const sealed = archives.seal({ scopeId: scope, runId, kind }, value);
  await tx.insert(predictionArchive).values({ id, runId, kind, envelope: sealed.envelope });
  for (let i = 0; i < sealed.chunks.length; i += 100)
    await tx
      .insert(predictionArchiveChunk)
      .values(
        sealed.chunks.slice(i, i + 100).map((ciphertext, j) => ({ archiveId: id, seq: i + j, ciphertext })),
      );
}
async function audit(
  tx: Db,
  scope: string,
  actor: PredictionPrincipal,
  runId: string,
  action: string,
  after: Record<string, unknown>,
) {
  await tx.insert(auditLog).values({
    actor: actor.email,
    module: "payment-prediction",
    action,
    entity: "prediction_run",
    entityId: runId,
    after: { scopeId: scope, ...after, publicationAuthorized: false },
  });
}
async function latestBatch(db: Db, runId: string) {
  const [b] = await db
    .select()
    .from(predictionT15Batch)
    .where(eq(predictionT15Batch.runId, runId))
    .orderBy(
      desc(predictionT15Batch.asOfDate),
      desc(predictionT15Batch.revision),
      desc(predictionT15Batch.id),
    )
    .limit(1);
  return b ?? null;
}

export async function registerT15(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  jobId: string,
  input: unknown,
  archives: PrivatePredictionArchives,
) {
  authorize(actor, "editor");
  RegisterInputSchema.parse(input);
  const { run, runId, job } = await context(db, scope, actor, jobId);
  const protocol = configuredT15Protocol();
  if (!protocol) deny("T15_PROTOCOL_REQUIRED", 503);
  const [existing] = await db
    .select()
    .from(predictionT15Register)
    .where(eq(predictionT15Register.runId, runId));
  if (existing) return existing;
  const report = await collectReport(db, scope, actor, jobId),
    hash = reportHash(report);
  const request = await loadArchivedRequest(db, archives, scope, runId);
  const now = new Date(),
    day = now.toISOString().slice(0, 10);
  if (run.closingDate > day) deny("T15_BEFORE_CLOSING");
  if (request.forecastEvents.length !== report.rows.length) deny("PREDICTION_RESULTS_INCONSISTENT");
  const snapshots = await db.select().from(predictionSnapshot).where(eq(predictionSnapshot.runId, runId));
  if (
    snapshots.length !== 2 ||
    !snapshots.some((s) => s.kind === "history") ||
    !snapshots.some((s) => s.kind === "forecast")
  )
    deny("T15_SOURCE_EVIDENCE_MISSING");
  for (const s of snapshots) {
    const stream = s.kind as "history" | "forecast";
    if (s.sourceSha256 !== request.snapshots[stream].sourceSha256 || s.createdAt > now || s.extractedAt > now)
      deny("T15_SOURCE_EVIDENCE_INVALID");
  }
  const blockers: string[] = [];
  const rawCodeReference = process.env.PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256 ?? "";
  const codeReference = /^[a-f0-9]{64}$/.test(rawCodeReference) ? rawCodeReference : null;
  if (!codeReference || !/^[a-f0-9]{64}$/.test(codeReference))
    blockers.push("T15_ENGINE_CODE_EVIDENCE_MISSING");
  if (day !== run.closingDate) blockers.push("T15_LATE_REGISTER_REPLAY");
  if (
    snapshots.some(
      (s) =>
        s.extractedAt.toISOString().slice(0, 10) !== run.closingDate ||
        s.createdAt.toISOString().slice(0, 10) !== run.closingDate,
    )
  )
    blockers.push("T15_SOURCE_NOT_FROZEN_AT_CLOSING");
  if (
    !job.finishedAt ||
    job.finishedAt > now ||
    job.finishedAt.toISOString().slice(0, 10) !== run.closingDate ||
    run.createdAt > now ||
    run.createdAt.toISOString().slice(0, 10) !== run.closingDate ||
    job.createdAt > now
  )
    blockers.push("T15_PREDICTIONS_NOT_FROZEN_AT_CLOSING");
  const mode = blockers.length ? ("REPLAY" as const) : ("PROSPECTIVE_CANDIDATE" as const);
  const id = randomUUID(),
    archiveId = randomUUID();
  const forecastSnapshot = snapshots.find((s) => s.kind === "forecast");
  if (!forecastSnapshot) deny("T15_SOURCE_EVIDENCE_MISSING");
  const registerRows = report.rows.map((r) => ({
    event_id: r.eventId,
    scenario: r.scenario,
    client_id: r.clientId,
    invoice_id: r.invoiceId,
    invoice_date: r.invoiceDate,
    prediction_cutoff_date: run.closingDate,
    predicted_payment_date: r.predictedDatePaymentExpected,
    prediction_method: r.method,
    prediction_status: r.status,
    source_snapshot: `prediction_snapshot:${forecastSnapshot.id}`,
    source_sha256: forecastSnapshot.sourceSha256,
    prediction_code_version: codeReference,
    model_version: run.modelVersion,
    rules_version: run.rulesVersion,
    feature_version: run.featureVersion,
  }));
  await db.transaction(async (tx) => {
    await tx
      .select({ id: predictionRun.id })
      .from(predictionRun)
      .where(eq(predictionRun.id, runId))
      .for("update");
    if ((await tx.select().from(predictionT15Register).where(eq(predictionT15Register.runId, runId))).length)
      return;
    await archiveIn(tx as unknown as Db, archives, scope, runId, archiveId, `t15-register:${id}`, {
      version: "t15-register/1",
      recordedAt: now.toISOString(),
      mode,
      blockers,
      protocol: protocol.value,
      protocolHash: protocol.hash,
      reportHash: hash,
      snapshots: snapshots.map((s) => ({
        id: s.id,
        kind: s.kind,
        sha256: s.sourceSha256,
        extractedAt: s.extractedAt.toISOString(),
      })),
      register: registerRows,
      rows: report.rows,
    });
    await tx.insert(predictionT15Register).values({
      id,
      runId,
      archiveId,
      protocolHash: protocol.hash,
      engineManifestSha256: codeReference,
      protocol: protocol.value,
      reportHash: hash,
      mode,
      blockers,
      createdBy: actor.email,
      createdAt: now,
    });
    await audit(tx as unknown as Db, scope, actor, runId, "t15.register.frozen", {
      registerId: id,
      jobId,
      mode,
      reportHash: hash,
    });
  });
  return (await db.select().from(predictionT15Register).where(eq(predictionT15Register.runId, runId)))[0];
}

/** Content reuse still binds every client request key, so a later changed payload cannot reuse it. */
async function reusedReconciliation(db: Db, runId: string, requestId: string, payloadHash: string) {
  const [record] = await db
    .select()
    .from(predictionT15Batch)
    .where(and(eq(predictionT15Batch.runId, runId), eq(predictionT15Batch.requestId, requestId)));
  if (record) {
    if (record.payloadHash !== payloadHash) deny("T15_IDEMPOTENCY_CONFLICT");
    return record;
  }
  const [entry] = await db
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(
      sql`${auditLog.module} = 'payment-prediction' AND ${auditLog.entityId} = ${runId} AND ${auditLog.action} = 't15.reconciliation.reused' AND ${auditLog.after}->>'requestId' = ${requestId}`,
    )
    .limit(1);
  if (!entry) return null;
  const link = entry.after as { payloadHash: string; batchId: string };
  if (link.payloadHash !== payloadHash) deny("T15_IDEMPOTENCY_CONFLICT");
  const [batch] = await db
    .select()
    .from(predictionT15Batch)
    .where(and(eq(predictionT15Batch.runId, runId), eq(predictionT15Batch.id, link.batchId)));
  if (!batch) deny("T15_SOURCE_EVIDENCE_INVALID");
  return batch;
}

export async function reconcileT15Run(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  jobId: string,
  value: ReconcileInput,
  archives: PrivatePredictionArchives,
) {
  authorize(actor, "editor");
  const input = ReconcileInputSchema.parse(value);
  const { runId } = await context(db, scope, actor, jobId);
  const [register] = await db
    .select()
    .from(predictionT15Register)
    .where(eq(predictionT15Register.runId, runId));
  if (!register) deny("T15_REGISTER_REQUIRED");
  const protocol = configuredT15Protocol();
  if (!protocol || protocol.hash !== register.protocolHash) deny("T15_PROTOCOL_MISMATCH");
  const payloadHash = sha256(canonicalJson({ actor: actor.email, ...input }));
  const existing = await reusedReconciliation(db, runId, input.requestId, payloadHash);
  if (existing) return existing;
  const observedJob = await new PredictionJobRepository(db, scope).get(input.observationJobId);
  const observationRunId = observedJob.preparedRunId ?? observedJob.id;
  if (observationRunId === runId) deny("T15_OBSERVATION_NOT_LATER");
  const request = await loadArchivedRequest(db, archives, scope, observationRunId);
  const [observedRun] = await db
    .select()
    .from(predictionRun)
    .where(and(eq(predictionRun.id, observationRunId), eq(predictionRun.scopeId, scope)));
  const now = new Date(),
    today = now.toISOString().slice(0, 10);
  if (
    !observedRun ||
    request.closingDate > today ||
    request.closingDate <= register.createdAt.toISOString().slice(0, 10) ||
    observedRun.createdAt <= register.createdAt ||
    observedRun.createdAt > now
  )
    deny("T15_OBSERVATION_NOT_LATER");
  const [snapshot] = await db
    .select()
    .from(predictionSnapshot)
    .where(and(eq(predictionSnapshot.runId, observationRunId), eq(predictionSnapshot.kind, "history")));
  if (
    !snapshot ||
    snapshot.createdAt <= register.createdAt ||
    snapshot.extractedAt <= register.createdAt ||
    snapshot.extractedAt > now ||
    snapshot.createdAt > now ||
    snapshot.sourceSha256 !== request.snapshots.history.sourceSha256
  )
    deny("T15_SOURCE_EVIDENCE_INVALID");
  const report = await collectReport(db, scope, actor, jobId);
  if (reportHash(report) !== register.reportHash) deny("PREDICTION_RESULTS_INCONSISTENT");
  let output: ReturnType<typeof reconcileT15>;
  try {
    output = reconcileT15(
      report,
      request.historicalInvoices,
      request.closingDate,
      register.createdAt.toISOString(),
      protocol.value,
      input.links,
    );
  } catch {
    deny("T15_LINK_INVALID", 400);
  }
  const quality = (await archiveValue(db, archives, scope, observationRunId, "quality_report")) as {
    reviews?: { stream?: string }[];
  };
  if (!Array.isArray(quality.reviews) || quality.reviews.some((r) => r.stream === "history"))
    output.summary.blockers.push("T15_OBSERVATION_HISTORY_REVIEW");
  if (register.mode !== "PROSPECTIVE_CANDIDATE") output.summary.blockers.push("T15_REPLAY_EXCLUDED");
  const id = randomUUID(),
    archiveId = randomUUID(),
    hash = sha256(
      canonicalJson({
        registerHash: register.reportHash,
        protocolHash: protocol.hash,
        observationRunId,
        asOfDate: request.closingDate,
        sourceSha256: snapshot.sourceSha256,
        links: input.links,
        ...output,
      }),
    );
  return db.transaction(async (tx) => {
    await tx
      .select({ id: predictionRun.id })
      .from(predictionRun)
      .where(eq(predictionRun.id, runId))
      .for("update");
    const reused = await reusedReconciliation(tx as unknown as Db, runId, input.requestId, payloadHash);
    if (reused) return reused;
    const [sameReport] = await tx
      .select()
      .from(predictionT15Batch)
      .where(and(eq(predictionT15Batch.runId, runId), eq(predictionT15Batch.reportHash, hash)));
    if (sameReport) {
      await audit(tx as unknown as Db, scope, actor, runId, "t15.reconciliation.reused", {
        jobId,
        requestId: input.requestId,
        payloadHash,
        batchId: sameReport.id,
      });
      return sameReport;
    }
    const latest = await latestBatch(tx as unknown as Db, runId);
    if (latest && latest.asOfDate > request.closingDate) deny("T15_OBSERVATION_OLDER_THAN_LATEST");
    await archiveIn(tx as unknown as Db, archives, scope, runId, archiveId, `t15-reconciliation:${id}`, {
      version: "t15-reconciliation/1",
      recordedAt: now.toISOString(),
      registerHash: register.reportHash,
      protocolHash: protocol.hash,
      observationRunId,
      observationSnapshotId: snapshot.id,
      observationSha256: snapshot.sourceSha256,
      asOfDate: request.closingDate,
      links: input.links,
      reportHash: hash,
      ...output,
    });
    const [batch] = await tx
      .insert(predictionT15Batch)
      .values({
        id,
        runId,
        observationRunId,
        requestId: input.requestId,
        payloadHash,
        reportHash: hash,
        archiveId,
        asOfDate: request.closingDate,
        summary: output.summary,
        createdBy: actor.email,
        createdAt: now,
      })
      .returning();
    for (let i = 0; i < output.rows.length; i += 100)
      await tx.insert(predictionObservation).values(
        output.rows.slice(i, i + 100).map((r) => ({
          id: randomUUID(),
          runId,
          batchId: id,
          eventId: r.eventId,
          observedPaidDate: r.observedPaidDate,
          matchedInvoiceId: r.matchedInvoiceId,
          evidenceArchiveId: archiveId,
          status: r.status,
          details: r,
        })),
      );
    await audit(tx as unknown as Db, scope, actor, runId, "t15.reconciled", {
      jobId,
      batchId: id,
      observationRunId,
      reportHash: hash,
      asOfDate: request.closingDate,
      events: output.rows.length,
    });
    return batch;
  });
}

export async function signT15Batch(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  jobId: string,
  value: SignatureInput,
) {
  const input = SignatureInputSchema.parse(value);
  authorize(actor, input.kind === "TECHNICAL" ? "admin" : "editor");
  const { runId } = await context(db, scope, actor, jobId);
  const protocol = configuredT15Protocol();
  if (!protocol) deny("T15_PROTOCOL_REQUIRED", 503);
  return db.transaction(async (tx) => {
    await tx
      .select({ id: predictionRun.id })
      .from(predictionRun)
      .where(eq(predictionRun.id, runId))
      .for("update");
    const [register] = await tx
      .select()
      .from(predictionT15Register)
      .where(eq(predictionT15Register.runId, runId));
    const [batch] = await tx
      .select()
      .from(predictionT15Batch)
      .where(and(eq(predictionT15Batch.runId, runId), eq(predictionT15Batch.id, input.batchId)));
    if (
      !register ||
      !batch ||
      register.protocolHash !== protocol.hash ||
      batch.reportHash !== input.reportHash
    )
      deny("T15_SIGNATURE_STALE");
    if (register.mode !== "PROSPECTIVE_CANDIDATE" || T15SummarySchema.parse(batch.summary).blockers.length)
      deny("T15_BATCH_BLOCKED");
    if ((await latestBatch(tx as unknown as Db, runId))?.id !== batch.id) deny("T15_SIGNATURE_STALE");
    const signatures = await tx
      .select()
      .from(predictionT15Signature)
      .where(eq(predictionT15Signature.runId, runId));
    const reused = signatures.find((s) => s.requestId === input.requestId);
    if (reused) {
      if (
        reused.batchId !== input.batchId ||
        reused.actor !== actor.email ||
        reused.kind !== input.kind ||
        reused.statement !== input.statement ||
        reused.reportHash !== input.reportHash
      )
        deny("T15_IDEMPOTENCY_CONFLICT");
      return reused;
    }
    const current = signatures.filter((s) => s.batchId === batch.id);
    if (current.some((s) => s.kind === input.kind)) deny("T15_SIGNATURE_ALREADY_RECORDED");
    if (input.kind === "BUSINESS") {
      if (!current.some((s) => s.kind === "TECHNICAL")) deny("T15_TECHNICAL_SIGNATURE_REQUIRED");
      if (current.some((s) => s.actor.toLowerCase() === actor.email.toLowerCase()))
        deny("T15_DISTINCT_SIGNERS_REQUIRED");
      const review = await reviewStateFor(tx as unknown as Db, jobId, runId, register.reportHash);
      if (review.status !== "APPROVED") deny("T15_REPORT_REVIEW_REQUIRED");
    }
    const [signature] = await tx
      .insert(predictionT15Signature)
      .values({
        id: randomUUID(),
        runId,
        batchId: batch.id,
        requestId: input.requestId,
        kind: input.kind,
        actor: actor.email,
        statement: input.statement,
        reportHash: input.reportHash,
      })
      .returning();
    await audit(tx as unknown as Db, scope, actor, runId, "t15.signed", {
      jobId,
      batchId: batch.id,
      kind: input.kind,
      signatureId: signature.id,
      reportHash: input.reportHash,
    });
    return signature;
  });
}
/** Read-only, paginated monitoring. Missing evidence is returned as blockers, never completed automatically. */
async function monitoringSnapshot(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  jobId: string,
  page = 1,
  pageSize: 25 | 50 | 100 = 50,
) {
  const { runId } = await context(db, scope, actor, jobId);
  if (!Number.isInteger(page) || page < 1 || page > 100000 || ![25, 50, 100].includes(pageSize))
    deny("PREDICTION_FILTERS_INVALID", 400);
  const protocol = configuredT15Protocol();
  const [register] = await db
    .select()
    .from(predictionT15Register)
    .where(eq(predictionT15Register.runId, runId));
  const batch = register ? await latestBatch(db, runId) : null;
  const signatureView = (s: typeof predictionT15Signature.$inferSelect) => ({
    kind: s.kind,
    actor: s.actor,
    statement: s.statement,
    createdAt: s.createdAt.toISOString(),
    reportHash: s.reportHash,
  });
  const signatures = batch
    ? await db
        .select()
        .from(predictionT15Signature)
        .where(eq(predictionT15Signature.batchId, batch.id))
        .orderBy(asc(predictionT15Signature.createdAt))
    : [];
  const [count] = batch
    ? await db
        .select({ n: sql<number>`count(*)::int` })
        .from(predictionObservation)
        .where(eq(predictionObservation.batchId, batch.id))
    : [{ n: 0 }];
  const totalPages = Math.ceil(count.n / pageSize),
    currentPage = Math.min(page, Math.max(1, totalPages));
  const stored = batch
    ? await db
        .select({ details: predictionObservation.details })
        .from(predictionObservation)
        .where(eq(predictionObservation.batchId, batch.id))
        .orderBy(asc(predictionObservation.eventId))
        .limit(pageSize)
        .offset((currentPage - 1) * pageSize)
    : [];
  const registered = await db
    .select({ registration: predictionT15Register, run: predictionRun })
    .from(predictionT15Register)
    .innerJoin(predictionRun, eq(predictionRun.id, predictionT15Register.runId))
    .where(eq(predictionRun.scopeId, scope))
    .limit(1001);
  if (registered.length > 1000) deny("PREDICTION_REPORT_TOO_LARGE", 413);
  const eligible = new Map<string, string[]>();
  const prospectiveDates = new Set<string>(),
    signedDates = new Set<string>();
  for (const item of registered) {
    if (item.registration.mode !== "PROSPECTIVE_CANDIDATE") continue;
    prospectiveDates.add(item.run.closingDate);
    if (!protocol || item.registration.protocolHash !== protocol.hash) continue;
    const b = await latestBatch(db, item.run.id);
    if (!b || T15SummarySchema.parse(b.summary).blockers.length) continue;
    const signs = await db
      .select()
      .from(predictionT15Signature)
      .where(eq(predictionT15Signature.batchId, b.id));
    if (
      !signs.some((s) => s.kind === "TECHNICAL") ||
      !signs.some((s) => s.kind === "BUSINESS") ||
      new Set(signs.map((s) => s.actor.toLowerCase())).size !== 2
    )
      continue;
    const rev = await reviewStateFor(db, jobId, item.run.id, item.registration.reportHash);
    if (rev.status !== "APPROVED") continue;
    signedDates.add(item.run.closingDate);
    const group = JSON.stringify([
      item.registration.protocolHash,
      item.registration.engineManifestSha256,
      item.run.modelVersion,
      item.run.rulesVersion,
      item.run.featureVersion,
    ]);
    eligible.set(group, [...(eligible.get(group) ?? []), item.run.closingDate]);
  }
  const threeReady = [...eligible.values()].some(threeConsecutiveClosures);
  const blockers = ["INT04_APPROVAL_PENDING", "INT05_TARGET_VALIDATION_PENDING"];
  if (!protocol) blockers.push("T15_PROTOCOL_REQUIRED");
  if (!register) blockers.push("T15_REGISTER_REQUIRED");
  else {
    blockers.push(...(register.blockers as string[]));
    if (protocol && register.protocolHash !== protocol.hash) blockers.push("T15_PROTOCOL_MISMATCH");
  }
  if (!batch) blockers.push("T15_OBSERVATION_REQUIRED");
  else {
    blockers.push(...T15SummarySchema.parse(batch.summary).blockers);
    if (signatures.length !== 2) blockers.push("T15_SIGNATURES_REQUIRED");
  }
  if (!threeReady) blockers.push("T15_THREE_CONSECUTIVE_CLOSURES_REQUIRED");
  return MonitoringViewSchema.parse({
    jobId,
    runId,
    protocolConfigured: protocol !== null,
    register: register
      ? {
          id: register.id,
          mode: register.mode,
          createdAt: register.createdAt.toISOString(),
          protocolHash: register.protocolHash,
          engineManifestSha256: register.engineManifestSha256,
          reportHash: register.reportHash,
          blockers: register.blockers,
        }
      : null,
    latestBatch: batch
      ? {
          id: batch.id,
          observationRunId: batch.observationRunId,
          asOfDate: batch.asOfDate,
          createdAt: batch.createdAt.toISOString(),
          reportHash: batch.reportHash,
          summary: batch.summary,
          signatures: signatures.map(signatureView),
        }
      : null,
    pagination: { page: currentPage, pageSize, totalRows: count.n, totalPages },
    rows: stored.map((r) => ObservationRowSchema.parse(r.details)),
    prospectiveClosures: prospectiveDates.size,
    signedMatureClosures: signedDates.size,
    threeConsecutiveClosuresReady: threeReady,
    blockers: [...new Set(blockers)],
    publicationAuthorized: false,
    reliabilityValidated: false,
  });
}

export async function readT15Monitoring(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  jobId: string,
  page = 1,
  pageSize: 25 | 50 | 100 = 50,
) {
  return db.transaction(
    (tx) => monitoringSnapshot(tx as unknown as Db, scope, actor, jobId, page, pageSize),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
