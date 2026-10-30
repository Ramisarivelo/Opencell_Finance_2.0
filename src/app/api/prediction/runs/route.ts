import { z } from "zod";
import { getDb } from "@/lib/db";
import { predictionCreationConfig } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal, readJson, sameOrigin } from "@/modules/payment-prediction/http";
import { queuePredictionRun } from "@/modules/payment-prediction/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** T08 : la route ne doit jamais dépasser la limite Vercel de 300 secondes. */
export const maxDuration = 300;

const body = z.strictObject({ closingDate: z.string() });

export async function POST(request: Request) {
  try {
    const actor = await principal("editor");
    sameOrigin(request);
    const config = predictionCreationConfig();
    const input = body.parse(await readJson(request, config.maxBodyBytes));
    const db = await getDb();
    const job = await queuePredictionRun(db, config, actor, input.closingDate);
    return jsonResponse({ status: job.reused ? "REUSED" : "QUEUED", ...job }, job.reused ? 200 : 202);
  } catch (error) {
    const result = failure(error);
    return jsonResponse(result.body, result.status);
  }
}
