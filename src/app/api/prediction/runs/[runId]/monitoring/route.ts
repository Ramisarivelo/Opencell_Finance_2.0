import { z } from "zod";
import { getDb } from "@/lib/db";
import { predictionScopeId } from "@/modules/payment-prediction/config";
import { failure, jsonResponse, principal } from "@/modules/payment-prediction/http";
import { readT15Monitoring } from "@/modules/payment-prediction/t15-monitoring";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const Query = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce
    .number()
    .refine((n) => [25, 50, 100].includes(n))
    .default(50),
});
export async function GET(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const actor = await principal("viewer"),
      { runId } = await context.params;
    z.uuid().parse(runId);
    const params = new URL(request.url).searchParams,
      values: Record<string, string> = {};
    for (const [k, v] of params) {
      if (k in values) throw new z.ZodError([]);
      values[k] = v;
    }
    const query = Query.parse(values);
    return jsonResponse(
      await readT15Monitoring(
        await getDb(),
        predictionScopeId(),
        actor,
        runId,
        query.page,
        query.pageSize as 25 | 50 | 100,
      ),
    );
  } catch (error) {
    const f = failure(error);
    return jsonResponse(f.body, f.status);
  }
}
