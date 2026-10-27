import "server-only";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getCurrentUser, requireUser } from "@/lib/server/session";
import { predictionArchivesFromEnvironment } from "./private-archives";
import { PredictionRepository } from "./repository";
/** Lazy server wiring: neither scope nor identity nor encryption key comes from HTTP input. */
export async function configuredPredictionRepository() {
  await requireUser();
  const scope = z.string().trim().min(1).max(256).safeParse(process.env.PAYMENT_PREDICTION_SCOPE_ID);
  if (!scope.success) throw new Error("PREDICTION_SCOPE_NOT_CONFIGURED");
  const archives = predictionArchivesFromEnvironment();
  return new PredictionRepository(await getDb(), scope.data, getCurrentUser, archives);
}
