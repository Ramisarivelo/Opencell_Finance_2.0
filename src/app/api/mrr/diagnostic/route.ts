import { getDb } from "@/lib/db";
import { loadFactForecast } from "@/lib/integrations/powerbi/fact-forecast";
import { loadFactRevenueRows } from "@/lib/integrations/powerbi/fact-revenue";
import { getCurrentUser } from "@/lib/server/session";
import { mrrT } from "@/modules/mrr/i18n";
import { buildMonthlyCells, monthlyCsv } from "@/modules/mrr/server/diagnostics";
import { currentLang } from "@/modules/mrr/server/lang";

/**
 * Export CSV d'appui (support) : Long code × Period × Scénario × sous-catégorie → Σ MRR, réel et prévision,
 * tel que stocké dans les instantanés Fact_Revenue. Séparateur « ; », décimale « . ».
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user)
    return Response.json({ error: mrrT(await currentLang())("api.sessionExpired") }, { status: 401 });
  const db = await getDb();
  const [real, forecast] = await Promise.all([loadFactRevenueRows(db), loadFactForecast(db)]);
  const csv = monthlyCsv(buildMonthlyCells(real.lines, forecast.lines));
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="fact-revenue-mrr-mensuel.csv"',
      "Cache-Control": "no-store",
    },
  });
}
