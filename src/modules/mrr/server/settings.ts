import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { appSetting } from "@/lib/db/schema";

const FORECAST_SOURCES_KEY = "mrr.forecastSources";

/**
 * Sources de prévision Fact_Revenue retenues pour le MRR (`null` = toutes les sources non réelles).
 * Réglage de sécurité contre le double compte quand plusieurs Source / TransType portent le même MRR.
 */
export async function getForecastSources(db: Db): Promise<string[] | null> {
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, FORECAST_SOURCES_KEY));
  const value = row?.value;
  return Array.isArray(value) && value.length > 0 ? value.map(String) : null;
}

export async function setForecastSources(db: Db, sources: string[] | null, actor: string): Promise<void> {
  const value = sources && sources.length > 0 ? sources : [];
  await db
    .insert(appSetting)
    .values({ key: FORECAST_SOURCES_KEY, value, updatedBy: actor })
    .onConflictDoUpdate({
      target: appSetting.key,
      set: { value, updatedBy: actor, updatedAt: new Date() },
    });
}
