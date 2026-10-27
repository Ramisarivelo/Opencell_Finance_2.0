import { getDb } from "@/lib/db";
import { predictionCreationConfig } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal, readJson, sameOrigin } from "@/modules/payment-prediction/http";
import { startUpload } from "@/modules/payment-prediction/upload-store";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const actor = await principal("editor");
    sameOrigin(request);
    const config = predictionCreationConfig();
    return jsonResponse(await startUpload(await getDb(), config, actor, await readJson(request, 4096)), 201);
  } catch (error) {
    const r = failure(error);
    return jsonResponse(r.body, r.status);
  }
}
