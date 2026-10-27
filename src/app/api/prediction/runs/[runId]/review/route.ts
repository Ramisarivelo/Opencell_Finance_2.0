import { z } from "zod";
import { getDb } from "@/lib/db";
import { predictionScopeId } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal, readJson, sameOrigin } from "@/modules/payment-prediction/http";
import { readReview, submitReview } from "@/modules/payment-prediction/review";
import { ReviewInputSchema } from "@/modules/payment-prediction/review-contracts";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Context = { params: Promise<{ runId: string }> };
export async function GET(_request: Request, context: Context) {
  try {
    const actor = await principal("viewer"),
      { runId } = await context.params;
    z.uuid().parse(runId);
    return jsonResponse(await readReview(await getDb(), predictionScopeId(), actor, runId));
  } catch (error) {
    const f = failure(error);
    return jsonResponse(f.body, f.status);
  }
}
export async function POST(request: Request, context: Context) {
  try {
    const actor = await principal("editor");
    sameOrigin(request);
    const { runId } = await context.params;
    z.uuid().parse(runId);
    const body = ReviewInputSchema.parse(await readJson(request, 12_288));
    return jsonResponse(await submitReview(await getDb(), predictionScopeId(), actor, runId, body));
  } catch (error) {
    const f = failure(error);
    return jsonResponse(f.body, f.status);
  }
}
