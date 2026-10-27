import "server-only";
import { and, asc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  auditLog,
  predictionEvent,
  predictionEventScenario,
  predictionJob,
  predictionResult,
  predictionRun,
} from "@/lib/db/schema";
import { PredictionJobError } from "./errors";
import { canonicalJson } from "./private-archives";

export const JOB_STATES = [
  "QUEUED",
  "EXTRACTING",
  "VALIDATING",
  "PREDICTING",
  "CHECKING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;
export const ACTIVE_JOB_STATES = ["EXTRACTING", "VALIDATING", "PREDICTING", "CHECKING"] as const;
export const TERMINAL_JOB_STATES = ["COMPLETED", "FAILED", "CANCELLED"] as const;
export type PredictionJobState = (typeof JOB_STATES)[number];
export type PredictionJobRecord = typeof predictionJob.$inferSelect;

const TERMINAL = [...TERMINAL_JOB_STATES];
const ACTIVE = [...ACTIVE_JOB_STATES];
const NEXT: Partial<Record<PredictionJobState, PredictionJobState>> = {
  EXTRACTING: "VALIDATING",
  VALIDATING: "PREDICTING",
  PREDICTING: "CHECKING",
};
const RETRYABLE = [
  /^HTTP_5\d\d$/,
  /^HTTP_429$/,
  /^REFRESH_/,
  /^NETWORK_/,
  /^ENGINE_TIMEOUT$/,
  /^PREDICTION_JOB_TIMEOUT$/,
];

export type CreateJobInput = {
  id: string;
  actor: string;
  closingDate: string;
  contractVersion: string;
  modelVersion: string;
  rulesVersion: string;
  featureVersion: string;
  identityVersion: string;
  idempotencyKey: string;
  maxAttempts: number;
};

export type ResultRow = {
  runId: string;
  eventId: string;
  scenario: string;
  predictedDatePaymentExpected: string | null;
  sourceExpectedPaymentDate: string | null;
  predictedDelayDays: number | null;
  method: string | null;
  status: string;
  reasonCodes: string[];
  historyInvoiceCount: number;
  confidence: unknown;
  interval: unknown;
  modelVersion: string;
  rulesVersion: string;
};

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export class PredictionJobRepository {
  constructor(
    private readonly db: Db,
    private readonly scopeId: string,
  ) {}

  private scoped(id: string) {
    return and(eq(predictionJob.id, id), eq(predictionJob.scopeId, this.scopeId));
  }

  async create(input: CreateJobInput) {
    return this.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(predictionJob)
        .values({
          id: input.id,
          scopeId: this.scopeId,
          createdBy: input.actor,
          closingDate: input.closingDate,
          contractVersion: input.contractVersion,
          modelVersion: input.modelVersion,
          rulesVersion: input.rulesVersion,
          featureVersion: input.featureVersion,
          identityVersion: input.identityVersion,
          idempotencyKey: input.idempotencyKey,
          maxAttempts: input.maxAttempts,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) {
        await tx.insert(auditLog).values({
          actor: input.actor,
          module: "payment-prediction",
          action: "job.queued",
          entity: "prediction_job",
          entityId: inserted.id,
          after: { scopeId: this.scopeId, closingDate: input.closingDate },
        });
        return { job: inserted, reused: false };
      }
      const [existing] = await tx
        .select()
        .from(predictionJob)
        .where(
          and(
            eq(predictionJob.scopeId, this.scopeId),
            eq(predictionJob.idempotencyKey, input.idempotencyKey),
          ),
        );
      if (!existing) throw new PredictionJobError("PREDICTION_JOB_CONFLICT", "File incohérente.", 500);
      if (
        existing.closingDate !== input.closingDate ||
        existing.modelVersion !== input.modelVersion ||
        existing.rulesVersion !== input.rulesVersion ||
        existing.featureVersion !== input.featureVersion
      )
        throw new PredictionJobError("PREDICTION_JOB_CONFLICT", "Clé d'idempotence réutilisée.", 409);
      await tx.insert(auditLog).values({
        actor: input.actor,
        module: "payment-prediction",
        action: "job.reused",
        entity: "prediction_job",
        entityId: existing.id,
        after: { scopeId: this.scopeId },
      });
      return { job: existing, reused: true };
    });
  }

  async get(id: string) {
    const [job] = await this.db.select().from(predictionJob).where(this.scoped(id));
    if (!job) throw new PredictionJobError("PREDICTION_JOB_NOT_FOUND", "Exécution introuvable.", 404);
    return job;
  }

  async cancel(id: string, actor: string) {
    return this.db.transaction(async (tx) => {
      const [job] = await tx.select().from(predictionJob).where(this.scoped(id)).for("update");
      if (!job) throw new PredictionJobError("PREDICTION_JOB_NOT_FOUND", "Exécution introuvable.", 404);
      if (TERMINAL.includes(job.state as (typeof TERMINAL)[number]))
        throw new PredictionJobError("PREDICTION_JOB_TERMINAL", "Exécution déjà terminée.", 409);
      const now = new Date();
      const [updated] = await tx
        .update(predictionJob)
        .set({
          state: "CANCELLED",
          cancelRequestedAt: now,
          finishedAt: now,
          updatedAt: now,
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
        })
        .where(this.scoped(id))
        .returning();
      await this.setRunState(tx, id, "CANCELLED");
      await tx.insert(auditLog).values({
        actor,
        module: "payment-prediction",
        action: "job.cancelled",
        entity: "prediction_job",
        entityId: id,
        before: { state: job.state },
        after: { state: "CANCELLED", scopeId: this.scopeId },
      });
      return updated;
    });
  }

  async claimNext(workerId: string, leaseSeconds: number) {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      // Serialize claims, not network work. One active prediction job per DB also
      // prevents simultaneous workers multiplying the ExecuteQueries rate.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(79203105)`);
      const [busy] = await tx
        .select({ id: predictionJob.id })
        .from(predictionJob)
        .where(and(inArray(predictionJob.state, ACTIVE), gt(predictionJob.leaseExpiresAt, now)))
        .limit(1);
      if (busy) return null;
      const stale = and(
        inArray(predictionJob.state, ACTIVE),
        or(lt(predictionJob.leaseExpiresAt, now), eq(predictionJob.leaseExpiresAt, now)),
      );
      const [candidate] = await tx
        .select()
        .from(predictionJob)
        .where(
          and(
            eq(predictionJob.scopeId, this.scopeId),
            or(
              and(
                eq(predictionJob.state, "QUEUED"),
                or(lt(predictionJob.availableAt, now), eq(predictionJob.availableAt, now)),
              ),
              stale,
            ),
            lt(predictionJob.attempts, predictionJob.maxAttempts),
          ),
        )
        .orderBy(asc(predictionJob.createdAt))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!candidate) return null;
      const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1_000);
      const [claimed] = await tx
        .update(predictionJob)
        .set({
          state: "EXTRACTING",
          progressCurrent: 1,
          attempts: candidate.attempts + 1,
          startedAt: candidate.startedAt ?? now,
          heartbeatAt: now,
          leaseOwner: workerId,
          leaseExpiresAt,
          updatedAt: now,
          errorCode: null,
        })
        .where(and(this.scoped(candidate.id), eq(predictionJob.attempts, candidate.attempts)))
        .returning();
      if (!claimed) throw new PredictionJobError("PREDICTION_JOB_CLAIM_LOST", "Exécution déjà prise.", 409);
      await this.setRunState(tx, candidate.id, "EXTRACTING");
      await tx.insert(auditLog).values({
        actor: workerId,
        module: "payment-prediction",
        action: "job.claimed",
        entity: "prediction_job",
        entityId: candidate.id,
        after: { scopeId: this.scopeId, attempt: claimed.attempts },
      });
      return claimed;
    });
  }

  /** Bind once to the canonical INT03 request, including an archive created before this job. */
  async bindPreparedRun(id: string, workerId: string, preparedRunId: string) {
    return this.db.transaction(async (tx) => {
      const [job] = await tx.select().from(predictionJob).where(this.scoped(id)).for("update");
      if (
        !job ||
        job.leaseOwner !== workerId ||
        !job.leaseExpiresAt ||
        job.leaseExpiresAt <= new Date() ||
        job.state !== "VALIDATING"
      )
        throw new PredictionJobError("PREDICTION_JOB_LEASE_LOST", "Bail perdu.", 409);
      const [run] = await tx
        .select()
        .from(predictionRun)
        .where(and(eq(predictionRun.id, preparedRunId), eq(predictionRun.scopeId, this.scopeId)));
      if (
        !run ||
        run.closingDate !== job.closingDate ||
        run.contractVersion !== job.contractVersion ||
        run.modelVersion !== job.modelVersion ||
        run.rulesVersion !== job.rulesVersion ||
        run.featureVersion !== job.featureVersion ||
        run.identityVersion !== job.identityVersion
      )
        throw new PredictionJobError("PREDICTION_RUN_CONTEXT_MISMATCH", "Archive hors contexte.", 409);
      if (job.preparedRunId && job.preparedRunId !== preparedRunId)
        throw new PredictionJobError("PREDICTION_RUN_BINDING_FROZEN", "Archive déjà rattachée.", 409);
      await tx.update(predictionJob).set({ preparedRunId, updatedAt: new Date() }).where(this.scoped(id));
      await this.setRunState(tx, id, job.state);
    });
  }

  /** A lease cannot be revived after expiry; cancellation also fences the process. */
  async heartbeat(id: string, workerId: string, leaseSeconds: number) {
    return this.db.transaction(async (tx) => {
      const [job] = await tx.select().from(predictionJob).where(this.scoped(id)).for("update");
      if (!job) throw new PredictionJobError("PREDICTION_JOB_NOT_FOUND", "Exécution introuvable.", 404);
      if (job.state === "CANCELLED" || job.cancelRequestedAt)
        throw new PredictionJobError("PREDICTION_JOB_CANCELLED", "Exécution annulée.", 409);
      const now = new Date();
      if (
        !ACTIVE.includes(job.state as (typeof ACTIVE)[number]) ||
        job.leaseOwner !== workerId ||
        !job.leaseExpiresAt ||
        job.leaseExpiresAt <= now
      )
        throw new PredictionJobError("PREDICTION_JOB_LEASE_LOST", "Bail perdu.", 409);
      await tx
        .update(predictionJob)
        .set({
          heartbeatAt: now,
          leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
          updatedAt: now,
        })
        .where(this.scoped(id));
    });
  }

  async checkpoint(
    id: string,
    workerId: string,
    target: PredictionJobState,
    progressCurrent: number,
    leaseSeconds: number,
  ) {
    return this.db.transaction(async (tx) => {
      const [job] = await tx.select().from(predictionJob).where(this.scoped(id)).for("update");
      if (!job) throw new PredictionJobError("PREDICTION_JOB_NOT_FOUND", "Exécution introuvable.", 404);
      if (job.state === "CANCELLED" || job.cancelRequestedAt)
        throw new PredictionJobError("PREDICTION_JOB_CANCELLED", "Exécution annulée.", 409);
      if (job.leaseOwner !== workerId || !job.leaseExpiresAt || job.leaseExpiresAt <= new Date())
        throw new PredictionJobError("PREDICTION_JOB_LEASE_LOST", "Bail perdu.", 409);
      if (NEXT[job.state as PredictionJobState] !== target)
        throw new PredictionJobError("PREDICTION_JOB_TRANSITION_INVALID", "Transition invalide.", 409);
      const now = new Date();
      const [updated] = await tx
        .update(predictionJob)
        .set({
          state: target,
          progressCurrent,
          heartbeatAt: now,
          leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1_000),
          updatedAt: now,
        })
        .where(this.scoped(id))
        .returning();
      await this.setRunState(tx, id, target);
      await tx.insert(auditLog).values({
        actor: workerId,
        module: "payment-prediction",
        action: "job.progress",
        entity: "prediction_job",
        entityId: id,
        after: { scopeId: this.scopeId, state: target, progressCurrent },
      });
      return updated;
    });
  }

  async complete(id: string, workerId: string, rows: ResultRow[]) {
    return this.db.transaction(async (tx) => {
      const [job] = await tx.select().from(predictionJob).where(this.scoped(id)).for("update");
      if (!job) throw new PredictionJobError("PREDICTION_JOB_NOT_FOUND", "Exécution introuvable.", 404);
      if (job.state === "CANCELLED" || job.cancelRequestedAt)
        throw new PredictionJobError("PREDICTION_JOB_CANCELLED", "Exécution annulée.", 409);
      if (
        job.state !== "CHECKING" ||
        job.leaseOwner !== workerId ||
        !job.leaseExpiresAt ||
        job.leaseExpiresAt <= new Date()
      )
        throw new PredictionJobError("PREDICTION_JOB_LEASE_LOST", "Bail perdu ou état invalide.", 409);
      const runId = job.preparedRunId ?? id;
      if (
        rows.some(
          (row) =>
            row.runId !== runId ||
            row.modelVersion !== job.modelVersion ||
            row.rulesVersion !== job.rulesVersion,
        )
      )
        throw new PredictionJobError("PREDICTION_RESULTS_CONTEXT_MISMATCH", "Résultats hors exécution.", 409);
      const expectedScenarios = await tx
        .select({ eventId: predictionEventScenario.eventId, scenario: predictionEventScenario.scenario })
        .from(predictionEventScenario)
        .where(eq(predictionEventScenario.runId, runId));
      const pair = (row: { eventId: string; scenario: string }) =>
        JSON.stringify([row.eventId, row.scenario]);
      if (canonicalJson(expectedScenarios.map(pair).sort()) !== canonicalJson(rows.map(pair).sort()))
        throw new PredictionJobError(
          "PREDICTION_RESULTS_POPULATION_MISMATCH",
          "Population de résultats incomplète.",
          409,
        );
      const eventIds = [...new Set(rows.map((row) => row.eventId))];
      const prepared = await tx
        .select({ eventId: predictionEvent.eventId })
        .from(predictionEvent)
        .where(and(eq(predictionEvent.runId, runId), inArray(predictionEvent.eventId, eventIds)));
      if (prepared.length !== eventIds.length)
        throw new PredictionJobError("PREDICTION_RESULTS_EVENT_MISMATCH", "Événement inconnu.", 409);
      const existing = await tx.select().from(predictionResult).where(eq(predictionResult.runId, runId));
      if (existing.length) {
        const expected = canonicalJson([...rows].sort(compareResult));
        const actual = canonicalJson(
          existing
            .map((row) => ({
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
            }))
            .sort(compareResult),
        );
        if (expected !== actual)
          throw new PredictionJobError(
            "PREDICTION_RESULTS_CONFLICT",
            "Résultats déjà figés différents.",
            409,
          );
      } else if (rows.length) {
        for (let offset = 0; offset < rows.length; offset += 500)
          await tx.insert(predictionResult).values(rows.slice(offset, offset + 500));
      }
      const now = new Date();
      const [updated] = await tx
        .update(predictionJob)
        .set({
          state: "COMPLETED",
          progressCurrent: job.progressTotal,
          finishedAt: now,
          updatedAt: now,
          heartbeatAt: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          errorCode: null,
        })
        .where(this.scoped(id))
        .returning();
      await this.setRunState(tx, id, "COMPLETED");
      await tx.insert(auditLog).values({
        actor: workerId,
        module: "payment-prediction",
        action: "job.completed",
        entity: "prediction_job",
        entityId: id,
        after: { scopeId: this.scopeId, rows: rows.length },
      });
      return updated;
    });
  }

  async fail(id: string, workerId: string, code: string, retryAfterSeconds = 0) {
    return this.db.transaction(async (tx) => {
      const [job] = await tx.select().from(predictionJob).where(this.scoped(id)).for("update");
      if (!job) throw new PredictionJobError("PREDICTION_JOB_NOT_FOUND", "Exécution introuvable.", 404);
      if (job.state === "CANCELLED" || job.cancelRequestedAt) {
        await this.setRunState(tx, id, "CANCELLED");
        return job;
      }
      if (job.leaseOwner !== workerId || !job.leaseExpiresAt || job.leaseExpiresAt <= new Date())
        throw new PredictionJobError("PREDICTION_JOB_LEASE_LOST", "Bail perdu.", 409);
      const retryable = RETRYABLE.some((pattern) => pattern.test(code));
      const retry = retryable && job.attempts < job.maxAttempts;
      const now = new Date();
      const state = retry ? "QUEUED" : "FAILED";
      const [updated] = await tx
        .update(predictionJob)
        .set({
          state,
          progressCurrent: retry ? 0 : job.progressCurrent,
          availableAt: retry
            ? new Date(now.getTime() + Math.max(5000 * 2 ** (job.attempts - 1), retryAfterSeconds * 1000))
            : job.availableAt,
          updatedAt: now,
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          finishedAt: retry ? null : now,
          errorCode: code,
        })
        .where(this.scoped(id))
        .returning();
      await this.setRunState(tx, id, state);
      await tx.insert(auditLog).values({
        actor: workerId,
        module: "payment-prediction",
        action: retry ? "job.retry" : "job.failed",
        entity: "prediction_job",
        entityId: id,
        after: { scopeId: this.scopeId, code, attempt: job.attempts },
      });
      return updated;
    });
  }

  /** Stale jobs that already consumed their bounded attempts cannot stay active forever. */
  async failExhausted() {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const stale = and(
        inArray(predictionJob.state, ACTIVE),
        or(lt(predictionJob.leaseExpiresAt, now), eq(predictionJob.leaseExpiresAt, now)),
      );
      const rows = await tx
        .select()
        .from(predictionJob)
        .where(and(eq(predictionJob.scopeId, this.scopeId), stale))
        .for("update", { skipLocked: true });
      const failed = rows.filter((job) => job.attempts >= job.maxAttempts);
      for (const job of failed) {
        await tx
          .update(predictionJob)
          .set({
            state: "FAILED",
            finishedAt: now,
            updatedAt: now,
            heartbeatAt: null,
            leaseOwner: null,
            leaseExpiresAt: null,
            errorCode: job.errorCode ?? "PREDICTION_WORKER_LEASE_EXPIRED",
          })
          .where(this.scoped(job.id));
        await this.setRunState(tx, job.id, "FAILED");
        await tx.insert(auditLog).values({
          actor: "lease-reaper",
          module: "payment-prediction",
          action: "job.failed",
          entity: "prediction_job",
          entityId: job.id,
          after: { scopeId: this.scopeId, code: "PREDICTION_WORKER_LEASE_EXPIRED", attempt: job.attempts },
        });
      }
      return failed.length;
    });
  }

  private async setRunState(tx: Tx, id: string, state: string): Promise<void> {
    const [job] = await tx
      .select({ preparedRunId: predictionJob.preparedRunId })
      .from(predictionJob)
      .where(this.scoped(id));
    await tx
      .update(predictionRun)
      .set({ state })
      .where(and(eq(predictionRun.id, job?.preparedRunId ?? id), eq(predictionRun.scopeId, this.scopeId)));
  }
}

function compareResult(
  a: Pick<ResultRow, "eventId" | "scenario">,
  b: Pick<ResultRow, "eventId" | "scenario">,
) {
  return `${a.eventId}\u0000${a.scenario}`.localeCompare(`${b.eventId}\u0000${b.scenario}`);
}
