import { hasRole } from "@/lib/core/roles";
import { getDb } from "@/lib/db";
import { requirePowerBiConfig } from "@/lib/integrations/powerbi/client";
import { fetchFactRevenueInvoices, storeFactRevenueSnapshot } from "@/lib/integrations/powerbi/fact-revenue";
import { getCurrentUser } from "@/lib/server/session";
import { currentLang } from "@/modules/mrr/server/lang";
import { refreshSanityWarnings } from "@/modules/mrr/server/sanity-snapshot";

// Extraction Power BI potentiellement longue (groupes de périodes, puis préfixes de Long code).
export const maxDuration = 300;

/**
 * Actualise l'instantané Fact_Revenue (lignes réelles : une par facture × ligne × période) depuis
 * Power BI. Réponse en flux NDJSON : des lignes `{"type":"progress",…}` pendant l'extraction, puis une
 * ligne finale `{"type":"done",…}` ou `{"type":"error",…}`.
 */
export async function POST() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Session expirée." }, { status: 401 });
  if (!hasRole(user.role, "editor"))
    return Response.json({ error: "Accès en lecture seule : rôle éditeur requis." }, { status: 403 });
  let config: ReturnType<typeof requirePowerBiConfig>;
  try {
    config = requirePowerBiConfig();
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 502 });
  }
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (value: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      try {
        const extraction = await fetchFactRevenueInvoices(config, (progress) =>
          send({ type: "progress", ...progress }),
        );
        send({ type: "progress", done: 1, total: 1, label: "enregistrement", rows: extraction.lines.length });
        const db = await getDb();
        const snapshot = await storeFactRevenueSnapshot(db, {
          datasetId: extraction.datasetId,
          lines: extraction.lines,
          actor: user.email,
          hasMrrColumn: extraction.hasMrrColumn,
          hasRevenueMtdColumn: extraction.hasRevenueMtdColumn,
          warnings: extraction.warnings,
          stats: extraction.stats,
        });
        const sanity = await refreshSanityWarnings(db, await currentLang()).catch(() => []);
        send({
          type: "done",
          rowCount: snapshot.rowCount,
          fetchedAt: snapshot.fetchedAt,
          latestInvoiceDate: snapshot.latestInvoiceDate,
          hasMrrColumn: extraction.hasMrrColumn,
          hasRevenueMtdColumn: extraction.hasRevenueMtdColumn,
          warnings: extraction.warnings,
          sanity,
        });
      } catch (error) {
        send({ type: "error", error: (error as Error).message });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8" } });
}
