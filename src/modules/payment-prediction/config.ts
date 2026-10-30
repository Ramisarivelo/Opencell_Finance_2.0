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

/** Contrat métier versionné du routage médiane client/catégorie/global. */
export const PREDICTION_RULES_VERSION = "prediction-rules/2026-10-30.1" as const;
export const PREDICTION_RULES = {
  minClientPaymentsForMedian: 5,
  minCategoryObservations: 5,
  fallbackOrder: ["CATEGORY", "GLOBAL"],
} as const;
export type PredictionRoutingProfile = {
  paymentCount: number;
  categoryObservations: number;
};
export function predictionRoute(p: PredictionRoutingProfile): {
  method: "CLIENT_MEDIAN" | "CATEGORY_MEDIAN" | "GLOBAL_MEDIAN";
  reason: "CLIENT_HISTORY_SUFFICIENT" | "INSUFFICIENT_CLIENT_HISTORY" | "INSUFFICIENT_CATEGORY_HISTORY";
} {
  if (p.paymentCount >= PREDICTION_RULES.minClientPaymentsForMedian)
    return { method: "CLIENT_MEDIAN", reason: "CLIENT_HISTORY_SUFFICIENT" };
  if (p.categoryObservations >= PREDICTION_RULES.minCategoryObservations)
    return { method: "CATEGORY_MEDIAN", reason: "INSUFFICIENT_CLIENT_HISTORY" };
  return {
    method: "GLOBAL_MEDIAN",
    reason: "INSUFFICIENT_CATEGORY_HISTORY",
  };
}
export function predictionNormalizeCategory(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("fr-FR") || "__MISSING__";
}
export function predictionFallbackLevel(
  p: Pick<PredictionRoutingProfile, "categoryObservations">,
): "CATEGORY" | "GLOBAL" {
  if (p.categoryObservations >= PREDICTION_RULES.minCategoryObservations) return "CATEGORY";
  return "GLOBAL";
}

/** T05 : lecture mathématique de l’artefact Cox, utilisée pour la parité. */
export type CoxServingPoint = { timeDays: number; survival: number };
export function coxSurvivalAt(baseSurvival: number, linearPredictor: number): number {
  if (
    !Number.isFinite(baseSurvival) ||
    !Number.isFinite(linearPredictor) ||
    baseSurvival < 0 ||
    baseSurvival > 1
  )
    throw new Error("COX_PARITY_INPUT_INVALID");
  return baseSurvival ** Math.exp(Math.max(-50, Math.min(50, linearPredictor)));
}
export function coxMedianFromCurve(
  curve: readonly CoxServingPoint[],
  linearPredictor: number,
): number | null {
  if (!Number.isFinite(linearPredictor)) throw new Error("COX_PARITY_INPUT_INVALID");
  const point = curve.find((value) => coxSurvivalAt(value.survival, linearPredictor) <= 0.5);
  return point?.timeDays ?? null;
}

/** T07 : contrat de fourchette P25–P75, sans extrapolation. */
export const PREDICTION_INTERVAL = { lowerQuantile: 0.25, upperQuantile: 0.75, level: 0.5 } as const;
export function predictionIntervalIsValid(
  interval: { lower: string; upper: string; level: number } | null,
  predictedDate: string | null,
): boolean {
  if (interval === null) return true;
  return (
    interval.level === PREDICTION_INTERVAL.level &&
    interval.lower <= interval.upper &&
    predictedDate !== null &&
    interval.lower <= predictedDate &&
    predictedDate <= interval.upper
  );
}
