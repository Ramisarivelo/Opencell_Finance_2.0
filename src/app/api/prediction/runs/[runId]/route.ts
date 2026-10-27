import { z } from "zod";
import { getDb } from "@/lib/db";
import { predictionScopeId } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal } from "@/modules/payment-prediction/http";
import { getPredictionRun } from "@/modules/payment-prediction/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const actor = await principal();
    const { runId } = await context.params;
    z.uuid().parse(runId);
    const db = await getDb();
    return jsonResponse({
      status: "OK",
      ...(await getPredictionRun(db, predictionScopeId(), actor, runId)),
    });
  } catch (error) {
    const result = failure(error);
    return jsonResponse(result.body, result.status);
  }
}
