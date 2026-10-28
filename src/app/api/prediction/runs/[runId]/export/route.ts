import { z } from "zod";
import { getDb } from "@/lib/db";
import { predictionScopeId } from "@/modules/payment-prediction/config";
import { PredictionJobError } from "@/modules/payment-prediction/errors";
import { failure, jsonResponse, principal } from "@/modules/payment-prediction/http";
import { predictionArchivesFromEnvironment } from "@/modules/payment-prediction/private-archives";
import { exportPredictionReport } from "@/modules/payment-prediction/report-export";
import { parseResultParams, type ResultFilters } from "@/modules/payment-prediction/results-contracts";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const actor = await principal("viewer"),
      { runId } = await context.params;
    z.uuid().parse(runId);
    const url = new URL(request.url);
    if (url.search.length > 4096)
      throw new PredictionJobError("PREDICTION_FILTERS_INVALID", "Filtres trop longs.", 400);
    let filters: ResultFilters;
    try {
      filters = parseResultParams(url.searchParams);
    } catch {
      throw new PredictionJobError("PREDICTION_FILTERS_INVALID", "Filtres invalides.", 400);
    }
    const output = await exportPredictionReport(
      await getDb(),
      predictionScopeId(),
      actor,
      runId,
      filters,
      predictionArchivesFromEnvironment(),
    );
    return new Response(new Uint8Array(output.bytes), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${output.filename}"`,
        "Cache-Control": "private, no-store",
        Vary: "Cookie",
        "X-Content-Type-Options": "nosniff",
        "X-Prediction-Export-Id": output.exportId,
        "X-Content-SHA256": output.sha256,
      },
    });
  } catch (error) {
    const f = failure(error);
    return jsonResponse(f.body, f.status);
  }
}
