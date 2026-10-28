import { z } from "zod";
import { getDb } from "@/lib/db";
import { predictionScopeId } from "@/modules/payment-prediction/config";
import { PredictionJobError } from "@/modules/payment-prediction/errors";
import { failure, jsonResponse, principal } from "@/modules/payment-prediction/http";
import { readPredictionResults } from "@/modules/payment-prediction/results";
import { parseResultParams, type ResultFilters } from "@/modules/payment-prediction/results-contracts";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const actor = await principal("viewer");
    const { runId } = await context.params;
    z.uuid().parse(runId);
    const url = new URL(request.url);
    if (url.search.length > 4096)
      throw new PredictionJobError("PREDICTION_FILTERS_INVALID", "Filtres trop volumineux.", 400);
    let filters: ResultFilters;
    try {
      filters = parseResultParams(url.searchParams);
    } catch {
      throw new PredictionJobError("PREDICTION_FILTERS_INVALID", "Filtres invalides.", 400);
    }
    const data = await readPredictionResults(await getDb(), predictionScopeId(), actor, runId, filters);
    return jsonResponse(data);
  } catch (error) {
    const result = failure(error);
    return jsonResponse(result.body, result.status);
  }
}
