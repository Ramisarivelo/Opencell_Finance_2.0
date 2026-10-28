import { getDb } from "@/lib/db";
import { predictionCreationConfig } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal, sameOrigin } from "@/modules/payment-prediction/http";
import { completeUpload } from "@/modules/payment-prediction/upload-store";
export const runtime = "nodejs";
export async function POST(request: Request, { params }: { params: Promise<{ uploadId: string }> }) {
  try {
    const actor = await principal("editor");
    sameOrigin(request);
    const { uploadId } = await params;
    return jsonResponse(await completeUpload(await getDb(), predictionCreationConfig(), actor, uploadId));
  } catch (error) {
    const r = failure(error);
    return jsonResponse(r.body, r.status);
  }
}
