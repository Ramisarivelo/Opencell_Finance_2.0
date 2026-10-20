import { z } from "zod";
import { requirePowerBiConfig } from "@/lib/integrations/powerbi/client";
import {
  EXPORT_TABLES,
  fetchPartitionRows,
  isExportTable,
  type Partition,
  planTableExport,
  powerBiExecutor,
} from "@/lib/integrations/powerbi/table-export";
import { requireUser } from "@/lib/server/session";

// Une requête = un plan (comptage) ou une partition de lignes ; le client enchaîne les partitions.
export const maxDuration = 300;

const ROWS_PER_MESSAGE = 2000;

const partition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("prefix"), value: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("exact"), value: z.string().max(200) }),
]);

const body = z.discriminatedUnion("step", [
  z.object({ step: z.literal("plan"), table: z.string() }),
  z.object({
    step: z.literal("rows"),
    table: z.string(),
    partitionColumn: z.string().max(200).nullable(),
    partition,
  }),
]);

/**
 * Export brut d'une table Power BI (liste blanche : Fact_Revenue, Fact_Revenue_Monthly), lu en direct dans
 * le modèle. `plan` renvoie colonnes, effectif et partitions en JSON ; `rows` répond en flux NDJSON
 * (`{"type":"rows","rows":[[…]]}` puis `{"type":"done"}` ou `{"type":"error"}`) pour ne pas buter sur la
 * limite de 4,5 Mo des réponses Vercel. Le classeur est généré dans le navigateur.
 */
export async function POST(request: Request) {
  try {
    await requireUser();
  } catch {
    return Response.json({ error: "Session expirée." }, { status: 401 });
  }
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !isExportTable(parsed.data.table)) {
    return Response.json({ error: "Requête d'export invalide." }, { status: 400 });
  }
  const input = parsed.data;
  const key = input.table as keyof typeof EXPORT_TABLES;

  let run: Awaited<ReturnType<typeof powerBiExecutor>>;
  try {
    run = await powerBiExecutor(requirePowerBiConfig());
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 502 });
  }

  if (input.step === "plan") {
    try {
      return Response.json(await planTableExport(run, key));
    } catch (error) {
      return Response.json({ error: (error as Error).message }, { status: 502 });
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (value: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      try {
        const [sample] = await run(`EVALUATE TOPN(1, '${EXPORT_TABLES[key]}')`);
        const columns = Object.keys(sample ?? {});
        // La colonne de partition est insérée dans la requête DAX : elle doit exister dans la table.
        if (input.partitionColumn !== null && !columns.includes(input.partitionColumn)) {
          throw new Error("Colonne de partition inconnue.");
        }
        const rows = await fetchPartitionRows(
          run,
          key,
          columns,
          input.partitionColumn,
          input.partition as Partition,
        );
        for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) {
          send({
            type: "rows",
            rows: rows.slice(i, i + ROWS_PER_MESSAGE).map((row) => columns.map((c) => row[c] ?? null)),
          });
        }
        send({ type: "done", count: rows.length });
      } catch (error) {
        send({ type: "error", error: (error as Error).message });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8" } });
}
