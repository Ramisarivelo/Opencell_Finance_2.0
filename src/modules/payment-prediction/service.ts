import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hasRole, type Role } from "@/lib/core/roles";
import type { Db } from "@/lib/db";
import type { PredictionCreationConfig } from "./config";
import { predictionSourceStamp } from "./database-source";
import { PredictionJobError } from "./errors";
import { type PredictionJobRecord, PredictionJobRepository, type PredictionJobState } from "./job-repository";
import { canonicalJson, sha256 } from "./private-archives";

export type PredictionPrincipal = { email: string; role: Role | null };
export type PredictionJobView = {
  runId: string;
  preparedRunId: string | null;
  state: PredictionJobState;
  progress: { current: number; total: number; percent: number };
  closingDate: string;
  nextAttemptAt: string | null;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequestedAt: string | null;
  errorCode: string | null;
  publicationAuthorized: false;
};

function principal(value: PredictionPrincipal, minimum: Role): PredictionPrincipal {
  if (!value.role || !hasRole(value.role, minimum) || !z.email().safeParse(value.email).success)
    throw new PredictionJobError("PREDICTION_ACCESS_DENIED", "Accès refusé.", 403);
  return value;
}

/** Closing dates are calendar month ends; no developer timezone or fixed year list is used. */
export function validClosingDate(value: unknown): string {
  const parsed = z.iso.date().safeParse(value);
  if (!parsed.success) throw new PredictionJobError("PREDICTION_INPUT_INVALID", "Arrêté invalide.", 400);
  const date = parsed.data;
  const timestamp = new Date(`${date}T00:00:00Z`);
  const year = timestamp.getUTCFullYear();
  if (
    Number.isNaN(timestamp.getTime()) ||
    year < 2000 ||
    year > 2100 ||
    new Date(timestamp.getTime() + 86_400_000).getUTCDate() !== 1
  )
    throw new PredictionJobError("PREDICTION_INPUT_INVALID", "Arrêté hors limites ou non mensuel.", 400);
  return date;
}

export async function queuePredictionRun(
  db: Db,
  config: PredictionCreationConfig,
  actor: PredictionPrincipal,
  closingDate: unknown,
) {
  principal(actor, "editor");
  const closing = validClosingDate(closingDate);
  // Les données de l'arrêté font partie de la clé : après une actualisation de Fact_Revenue ou une
  // republication billing, un nouveau traitement est créé au lieu de réutiliser l'ancien.
  const sources = await predictionSourceStamp(db, closing);
  const idempotencyKey = sha256(
    canonicalJson({
      scopeId: config.scopeId,
      closingDate: closing,
      sources,
      contractVersion: config.contractVersion,
      modelVersion: config.modelVersion,
      rulesVersion: config.rulesVersion,
      featureVersion: config.featureVersion,
      identityVersion: config.identityVersion,
    }),
  );
  const result = await new PredictionJobRepository(db, config.scopeId).create({
    id: randomUUID(),
    actor: actor.email,
    closingDate: closing,
    contractVersion: config.contractVersion,
    modelVersion: config.modelVersion,
    rulesVersion: config.rulesVersion,
    featureVersion: config.featureVersion,
    identityVersion: config.identityVersion,
    idempotencyKey,
    maxAttempts: config.maxAttempts,
  });
  return { ...view(result.job), reused: result.reused };
}

export async function getPredictionRun(db: Db, scopeId: string, actor: PredictionPrincipal, runId: string) {
  principal(actor, "viewer");
  z.uuid().parse(runId);
  return view(await new PredictionJobRepository(db, scopeId).get(runId));
}

export async function cancelPredictionRun(
  db: Db,
  scopeId: string,
  actor: PredictionPrincipal,
  runId: string,
) {
  principal(actor, "editor");
  z.uuid().parse(runId);
  return view(await new PredictionJobRepository(db, scopeId).cancel(runId, actor.email));
}

export function view(job: PredictionJobRecord): PredictionJobView {
  const total = job.progressTotal;
  return {
    runId: job.id,
    preparedRunId: job.preparedRunId,
    state: job.state as PredictionJobState,
    progress: {
      current: job.progressCurrent,
      total,
      percent: total > 0 ? Math.min(100, Math.round((job.progressCurrent / total) * 100)) : 0,
    },
    closingDate: job.closingDate,
    nextAttemptAt: job.state === "QUEUED" && job.attempts > 0 ? job.availableAt.toISOString() : null,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    cancelRequestedAt: job.cancelRequestedAt?.toISOString() ?? null,
    errorCode: job.errorCode,
    publicationAuthorized: false,
  };
}
