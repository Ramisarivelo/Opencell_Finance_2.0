import { getDb } from "@/lib/db";
import { predictionScopeId } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal, readJson, sameOrigin } from "@/modules/payment-prediction/http";
import { predictionArchivesFromEnvironment } from "@/modules/payment-prediction/private-archives";
import { putUploadChunk } from "@/modules/payment-prediction/upload-store";
export const runtime = "nodejs";
export async function POST(request: Request, { params }: { params: Promise<{ uploadId: string }> }) {
  try {
    const actor = await principal("editor");
    sameOrigin(request);
    const { uploadId } = await params;
    return jsonResponse(
      await putUploadChunk(
        await getDb(),
        await predictionScopeId(),
        actor,
        uploadId,
        await readJson(request, 1500000),
        predictionArchivesFromEnvironment(),
      ),
    );
  } catch (error) {
    const r = failure(error);
    return jsonResponse(r.body, r.status);
  }
}
