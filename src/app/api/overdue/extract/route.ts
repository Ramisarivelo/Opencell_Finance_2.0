import { z } from "zod";
import { todayParis } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { requireUser } from "@/lib/server/session";
import { overdueSetup, pennylaneReader } from "@/modules/overdue/config";
import { advanceExtraction, startExtraction } from "@/modules/overdue/extraction";
import { createRun, loadRun, saveStep } from "@/modules/overdue/extraction-store";
export const maxDuration = 300;
export async function POST(request: Request) {
  const user = await requireUser();
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return Response.json({ error: "Origine refusée." }, { status: 403 });
  try {
    const input = z.object({ id: z.uuid().optional() }).parse(await request.json());
    const db = await getDb();
    const reader = pennylaneReader(todayParis());
    let run = input.id
      ? await loadRun(db, input.id)
      : await createRun(db, await startExtraction(reader, todayParis()), user.email);
    if (!run || run.state.companyId !== overdueSetup().companyId)
      throw new Error("Extraction introuvable pour cette société.");
    if (run.status === "failed") throw new Error(run.error ?? "Extraction échouée.");
    if (run.status === "running")
      run = await saveStep(
        db,
        run,
        await advanceExtraction(reader, run.state, {
          maxPages: 3,
          maxInvoices: 10,
          deadline: Date.now() + 20000,
        }),
      );
    return Response.json({
      id: run.id,
      complete: run.status === "complete",
      phase: run.state.phase,
      scanned: run.state.invoicesScanned,
      done: run.state.nextCandidate,
      total: run.state.candidates.length,
    });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Extraction impossible." },
      { status: 400 },
    );
  }
}
