import "server-only";
import { z } from "zod";
import { booleanEnv } from "@/lib/server/env";
import { CONTRACT_VERSION } from "./contracts";
import { PredictionJobError } from "./errors";

const nonEmpty = z.string().trim().min(1).max(256);

export type PredictionCreationConfig = {
  enabled: true;
  scopeId: string;
  contractVersion: string;
  modelVersion: string;
  rulesVersion: string;
  featureVersion: string;
  identityVersion: string;
  maxBodyBytes: number;
  maxAttempts: number;
};

export function predictionScopeId(): string {
  const value = nonEmpty.safeParse(process.env.PAYMENT_PREDICTION_SCOPE_ID);
  if (!value.success)
    throw new PredictionJobError("PREDICTION_SCOPE_NOT_CONFIGURED", "Périmètre serveur absent.", 503);
  return value.data;
}

function version(name: string): string {
  const value = nonEmpty.safeParse(process.env[name]);
  if (!value.success)
    throw new PredictionJobError("PREDICTION_CONFIGURATION_INCOMPLETE", `${name} absent.`, 503);
  return value.data;
}

export function predictionCreationConfig(): PredictionCreationConfig {
  let enabled: boolean;
  try {
    enabled = booleanEnv("PAYMENT_PREDICTION_ENABLED", false);
  } catch {
    throw new PredictionJobError(
      "PREDICTION_CONFIGURATION_INVALID",
      "Indicateur d'activation invalide.",
      503,
    );
  }
  if (!enabled) throw new PredictionJobError("PREDICTION_MODULE_DISABLED", "Module non activé.", 503);
  const attempts = z.coerce
    .number()
    .int()
    .min(1)
    .max(5)
    .safeParse(process.env.PAYMENT_PREDICTION_MAX_ATTEMPTS ?? 2);
  if (!attempts.success)
    throw new PredictionJobError("PREDICTION_CONFIGURATION_INVALID", "Nombre de reprises invalide.", 503);
  return {
    enabled: true,
    scopeId: predictionScopeId(),
    contractVersion: CONTRACT_VERSION,
    modelVersion: version("PAYMENT_PREDICTION_MODEL_VERSION"),
    rulesVersion: version("PAYMENT_PREDICTION_RULES_VERSION"),
    featureVersion: version("PAYMENT_PREDICTION_FEATURE_VERSION"),
    identityVersion: "evt-v1",
    maxBodyBytes: 4_096,
    maxAttempts: attempts.data,
  };
}

export type WorkerConfig = {
  scopeId: string;
  workerId: string;
  leaseSeconds: number;
  idleMilliseconds: number;
  jobTimeoutMs?: number;
};

export function workerConfig(): WorkerConfig {
  const lease = z.coerce
    .number()
    .int()
    .min(5)
    .max(3_600)
    .safeParse(process.env.PAYMENT_PREDICTION_WORKER_LEASE_SECONDS ?? 120);
  const workerId = nonEmpty.safeParse(process.env.PAYMENT_PREDICTION_WORKER_ID);
  if (!lease.success || !workerId.success)
    throw new PredictionJobError(
      "PREDICTION_WORKER_CONFIGURATION_INVALID",
      "Configuration worker invalide.",
      503,
    );
  const timeout = z.coerce
    .number()
    .int()
    .min(10_000)
    .max(3_600_000)
    .safeParse(process.env.PAYMENT_PREDICTION_JOB_TIMEOUT_MS ?? 1_800_000);
  if (!timeout.success)
    throw new PredictionJobError("PREDICTION_WORKER_CONFIGURATION_INVALID", "Durée maximale invalide.", 503);
  return {
    jobTimeoutMs: timeout.data,
    scopeId: predictionScopeId(),
    workerId: workerId.data,
    leaseSeconds: lease.data,
    idleMilliseconds: 2_000,
  };
}

/** Explicit, private name -> canonical client id directory. No fuzzy matching is invented. */
export function clientDirectoryFromEnvironment(): Readonly<Record<string, string>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(process.env.PAYMENT_PREDICTION_CLIENT_DIRECTORY_JSON ?? "");
  } catch {
    throw new PredictionJobError(
      "PREDICTION_CLIENT_DIRECTORY_NOT_CONFIGURED",
      "Référentiel client absent.",
      503,
    );
  }
  const directory = z.record(z.string().trim().min(1).max(512), nonEmpty).safeParse(parsed);
  if (!directory.success)
    throw new PredictionJobError("PREDICTION_CLIENT_DIRECTORY_INVALID", "Référentiel client invalide.", 503);
  return directory.data;
}
