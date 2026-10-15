import { getDb } from "@/lib/db";
import { requirePowerBiConfig } from "@/lib/integrations/powerbi/client";
import { fetchFactRevenueInvoices, storeFactRevenueSnapshot } from "@/lib/integrations/powerbi/fact-revenue";
import { getCurrentUser } from "@/lib/server/session";

// Extraction Power BI potentiellement longue (découpage par année puis par mois).
export const maxDuration = 300;

/** Actualise l'instantané Fact_Revenue (factures réelles) depuis Power BI. */
export async function POST() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Session expirée." }, { status: 401 });
  try {
    const config = requirePowerBiConfig();
    const { datasetId, lines } = await fetchFactRevenueInvoices(config);
    const db = await getDb();
    const snapshot = await storeFactRevenueSnapshot(db, { datasetId, lines, actor: user.email });
    return Response.json({
      rowCount: snapshot.rowCount,
      fetchedAt: snapshot.fetchedAt,
      latestInvoiceDate: snapshot.latestInvoiceDate,
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 502 });
  }
}
