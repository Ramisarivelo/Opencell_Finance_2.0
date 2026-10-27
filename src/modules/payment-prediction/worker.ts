import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { predictionRun } from "@/lib/db/schema";
import type { WorkerConfig } from "./config";
import { type PredictionRequest, type PredictionResponse, validateExchange } from "./contracts";
import type { EngineRunner } from "./engine";
import { PredictionEngineError, PredictionJobError, PredictionSourceError } from "./errors";
import { type PredictionJobRecord, PredictionJobRepository, type ResultRow } from "./job-repository";
import type { PrivatePredictionArchives } from "./private-archives";
import { loadArchivedRequest, PredictionRepository } from "./repository";
import type { ExtractedSources } from "./source-extraction";
import type { ClientDirectory } from "./source-mapper";
import { parseUploadedSources, uploadSnapshotId } from "./upload-source";
import { uploadedInput } from "./upload-store";

export type FetchedSources = ExtractedSources & {
  datasetId: string;
  startedAt: string;
  finishedAt: string;
  refreshStamp: string;
  consistency: "COUNTS_AND_REFRESH_HISTORY_ONLY";
};

export type WorkerDependencies = {
  db: Db;
  config: WorkerConfig;
  archives: PrivatePredictionArchives;
  clients: ClientDirectory;
  fetchSources: (signal?: AbortSignal) => Promise<FetchedSources>;
  verifyEngine: (signal?: AbortSignal) => Promise<void>;
  engine: EngineRunner;
};

export type WorkerOutcome = {
  jobId: string;
  state: string;
  errorCode?: string;
};

/** One bounded unit of work; callers own the loop and process shutdown. */
export async function workOnce(deps: WorkerDependencies): Promise<WorkerOutcome | null> {
  const repository = new PredictionJobRepository(deps.db, deps.config.scopeId);
  await repository.failExhausted();
  // Unique per attempt, even after a worker restart with the same configured id.
  const owner = `${deps.config.workerId}:${randomUUID()}`;
  const job = await repository.claimNext(owner, deps.config.leaseSeconds);
  if (!job) return null;
  const attempt = { ...deps, config: { ...deps.config, workerId: owner } };
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new PredictionJobError("PREDICTION_JOB_TIMEOUT", "Durée maximale dépassée.", 504)),
    deps.config.jobTimeoutMs ?? 1_800_000,
  );
  let pending = Promise.resolve();
  const heartbeat = setInterval(
    () => {
      pending = pending
        .then(async () => {
          if (!controller.signal.aborted) await repository.heartbeat(job.id, owner, deps.config.leaseSeconds);
        })
        .catch((error) => controller.abort(error));
    },
    Math.min(5000, Math.max(50, Math.floor((deps.config.leaseSeconds * 1000) / 3))),
  );
  try {
    await abortable(execute(attempt, job, controller.signal), controller.signal);
    return { jobId: job.id, state: "COMPLETED" };
  } catch (error) {
    const code = stableCode(error);
    try {
      const failed = await repository.fail(
        job.id,
        owner,
        code,
        error instanceof PredictionSourceError ? error.retryAfterSeconds : undefined,
      );
      return { jobId: job.id, state: failed.state, errorCode: code };
    } catch (failure) {
      if (!(failure instanceof PredictionJobError) || failure.code !== "PREDICTION_JOB_LEASE_LOST")
        throw failure;
      // A fenced worker must never overwrite a newer attempt or terminal result.
      return {
        jobId: job.id,
        state: (await repository.get(job.id)).state,
        errorCode: "PREDICTION_JOB_LEASE_LOST",
      };
    }
  } finally {
    clearTimeout(timeout);
    clearInterval(heartbeat);
    await pending;
  }
}

function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", abort, { once: true });
  });
}

async function execute(deps: WorkerDependencies, job: PredictionJobRecord, signal: AbortSignal) {
  const repository = new PredictionJobRepository(deps.db, deps.config.scopeId);
  await abortable(deps.verifyEngine(signal), signal);
  signal.throwIfAborted();
  const request = await preparedRequest(deps, job, signal);
  signal.throwIfAborted();
  await repository.checkpoint(job.id, deps.config.workerId, "PREDICTING", 3, deps.config.leaseSeconds);
  const raw = await abortable(deps.engine(request, signal), signal);
  signal.throwIfAborted();
  assertNoLabels(raw);
  let response: PredictionResponse;
  try {
    response = validateExchange(request, raw);
  } catch {
    throw new PredictionEngineError("ENGINE_RESPONSE_INVALID");
  }
  await repository.checkpoint(job.id, deps.config.workerId, "CHECKING", 4, deps.config.leaseSeconds);
  await repository.complete(job.id, deps.config.workerId, response.rows.map(toResultRow));
}

async function preparedRequest(
  deps: WorkerDependencies,
  job: PredictionJobRecord,
  signal: AbortSignal,
): Promise<PredictionRequest> {
  const current = await new PredictionJobRepository(deps.db, deps.config.scopeId).get(job.id);
  const archivedRunId = current.preparedRunId ?? job.id;
  const [existing] = await deps.db
    .select({ id: predictionRun.id })
    .from(predictionRun)
    .where(and(eq(predictionRun.id, archivedRunId), eq(predictionRun.scopeId, deps.config.scopeId)));
  let request: PredictionRequest;
  const jobs = new PredictionJobRepository(deps.db, deps.config.scopeId);
  if (existing) {
    await jobs.checkpoint(job.id, deps.config.workerId, "VALIDATING", 2, deps.config.leaseSeconds);
    await jobs.bindPreparedRun(job.id, deps.config.workerId, archivedRunId);
    try {
      request = await loadArchivedRequest(deps.db, deps.archives, deps.config.scopeId, archivedRunId);
    } catch {
      throw new PredictionJobError("PREDICTION_RUN_ARCHIVE_INVALID", "Archive de requête illisible.", 409);
    }
  } else {
    const uploaded = await uploadedInput(deps.db, deps.config.scopeId, job.id, deps.archives);
    let sources: FetchedSources;
    if (uploaded) {
      const chunks: Buffer[] = [];
      for await (const chunk of uploaded.bytes) {
        signal.throwIfAborted();
        chunks.push(chunk);
      }
      const parsed = await parseUploadedSources(Buffer.concat(chunks), uploaded.filename);
      const now = new Date().toISOString();
      sources = {
        ...parsed,
        datasetId: randomUUID(),
        startedAt: now,
        finishedAt: now,
        refreshStamp: uploadSnapshotId(parsed),
        consistency: "COUNTS_AND_REFRESH_HISTORY_ONLY",
      };
    } else {
      sources = await abortable(deps.fetchSources(signal), signal);
    }
    signal.throwIfAborted();
    await jobs.checkpoint(job.id, deps.config.workerId, "VALIDATING", 2, deps.config.leaseSeconds);
    const repository = new PredictionRepository(
      deps.db,
      deps.config.scopeId,
      async () => ({ email: workerEmail(deps.config.workerId), role: "editor" }),
      deps.archives,
    );
    const prepared = await repository.prepare({
      sources,
      context: {
        runId: job.id,
        closingDate: job.closingDate,
        modelVersion: job.modelVersion,
        rulesVersion: job.rulesVersion,
        featureVersion: job.featureVersion,
        extractedAt: sources.finishedAt,
      },
      clients: deps.clients,
      provenance: {
        datasetId: sources.datasetId,
        startedAt: sources.startedAt,
        finishedAt: sources.finishedAt,
        refreshStamp: sources.refreshStamp,
        consistency: sources.consistency,
      },
    });
    await jobs.bindPreparedRun(job.id, deps.config.workerId, prepared.runId);
    request = await loadArchivedRequest(deps.db, deps.archives, deps.config.scopeId, prepared.runId);
  }
  signal.throwIfAborted();
  const frozen = {
    contractVersion: job.contractVersion,
    closingDate: job.closingDate,
    modelVersion: job.modelVersion,
    rulesVersion: job.rulesVersion,
    featureVersion: job.featureVersion,
  } as const;
  for (const key of Object.keys(frozen) as (keyof typeof frozen)[]) {
    if (request[key] !== frozen[key])
      throw new PredictionJobError("PREDICTION_RUN_CONTEXT_MISMATCH", "Contexte figé incohérent.", 409);
  }
  return request;
}

function toResultRow(row: PredictionResponse["rows"][number]): ResultRow {
  return {
    runId: row.runId,
    eventId: row.eventId,
    scenario: row.scenario,
    predictedDatePaymentExpected: row.predictedDatePaymentExpected,
    sourceExpectedPaymentDate: row.sourceExpectedPaymentDate,
    predictedDelayDays: row.predictedDelayDays,
    method: row.method,
    status: row.status,
    reasonCodes: row.reasonCodes,
    historyInvoiceCount: row.historyInvoiceCount,
    confidence: row.confidence,
    interval: row.interval,
    modelVersion: row.modelVersion,
    rulesVersion: row.rulesVersion,
  };
}

/** Observed payment dates are labels, never model inputs or outputs (INT05 gate). */
function assertNoLabels(value: unknown, depth = 0) {
  if (depth > 12) throw new PredictionEngineError("ENGINE_RESPONSE_TOO_DEEP");
  if (Array.isArray(value)) {
    for (const item of value) assertNoLabels(item, depth + 1);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (/date[_\s]?paid/i.test(key) || /^paid[_\s]?date$/i.test(key))
      throw new PredictionEngineError("ENGINE_LABEL_LEAK");
    assertNoLabels(child, depth + 1);
  }
}

function workerEmail(workerId: string): string {
  const local =
    workerId
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, "-")
      .slice(0, 64) || "worker";
  return `${local}@worker.invalid`;
}

function stableCode(error: unknown): string {
  if (error instanceof PredictionJobError || error instanceof PredictionEngineError) return error.code;
  if (error instanceof PredictionSourceError) return error.code;
  if (error instanceof Error && /^[A-Z][A-Z0-9_]{2,127}$/.test(error.message)) return error.message;
  return "PREDICTION_JOB_FAILED";
}
