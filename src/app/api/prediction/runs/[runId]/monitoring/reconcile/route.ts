import { z } from "zod";
import { getDb } from "@/lib/db";
import { predictionScopeId } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal, readJson, sameOrigin } from "@/modules/payment-prediction/http";
import { predictionArchivesFromEnvironment } from "@/modules/payment-prediction/private-archives";
import { ReconcileInputSchema } from "@/modules/payment-prediction/t15-contracts";
import { readT15Monitoring, reconcileT15Run } from "@/modules/payment-prediction/t15-monitoring";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const actor = await principal("editor");
    sameOrigin(request);
    const { runId } = await context.params;
    z.uuid().parse(runId);
    const input = ReconcileInputSchema.parse(await readJson(request, 650000));
    const db = await getDb(),
      scope = predictionScopeId();
    await reconcileT15Run(db, scope, actor, runId, input, predictionArchivesFromEnvironment());
    return jsonResponse(await readT15Monitoring(db, scope, actor, runId));
  } catch (error) {
    const f = failure(error);
    return jsonResponse(f.body, f.status);
  }
}
