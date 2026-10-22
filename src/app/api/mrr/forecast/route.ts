import { hasRole } from "@/lib/core/roles";
import { getDb } from "@/lib/db";
import { requirePowerBiConfig } from "@/lib/integrations/powerbi/client";
import { fetchFactForecast, storeFactForecastSnapshot } from "@/lib/integrations/powerbi/fact-forecast";
import { getCurrentUser } from "@/lib/server/session";
import { mrrT } from "@/modules/mrr/i18n";
import { currentLang } from "@/modules/mrr/server/lang";

// Extraction Power BI potentiellement longue (découpage par scénario puis par préfixe de Long code).
export const maxDuration = 300;

/**
 * Actualise l'instantané des lignes PRÉVISIONNELLES de Fact_Revenue (Source ≠ Pennylane / Legacy),
 * séparé de l'instantané des factures réelles. Renvoie la découverte Source / TransType / Scenario.
 */
export async function POST() {
  const user = await getCurrentUser();
  if (!user)
    return Response.json({ error: mrrT(await currentLang())("api.sessionExpired") }, { status: 401 });
  if (!hasRole(user.role, "editor"))
    return Response.json({ error: "Accès en lecture seule : rôle éditeur requis." }, { status: 403 });
  try {
    const config = requirePowerBiConfig();
    const extraction = await fetchFactForecast(config);
    const db = await getDb();
    const snapshot = await storeFactForecastSnapshot(db, { ...extraction, actor: user.email });
    return Response.json({
      rowCount: snapshot.rowCount,
      fetchedAt: snapshot.fetchedAt,
      hasMrrColumn: extraction.hasMrrColumn,
      hasRevenueMtdColumn: extraction.hasRevenueMtdColumn,
      warnings: extraction.warnings,
      discovery: extraction.discovery.slice(0, 60),
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 502 });
  }
}
