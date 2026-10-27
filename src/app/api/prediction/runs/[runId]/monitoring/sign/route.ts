import { z } from "zod";
import { getDb } from "@/lib/db";
import { predictionScopeId } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal, readJson, sameOrigin } from "@/modules/payment-prediction/http";
import { SignatureInputSchema } from "@/modules/payment-prediction/t15-contracts";
import { readT15Monitoring, signT15Batch } from "@/modules/payment-prediction/t15-monitoring";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const actor = await principal("editor");
    sameOrigin(request);
    const { runId } = await context.params;
    z.uuid().parse(runId);
    const input = SignatureInputSchema.parse(await readJson(request, 12288));
    const db = await getDb(),
      scope = predictionScopeId();
    await signT15Batch(db, scope, actor, runId, input);
    return jsonResponse(await readT15Monitoring(db, scope, actor, runId));
  } catch (error) {
    const f = failure(error);
    return jsonResponse(f.body, f.status);
  }
}
