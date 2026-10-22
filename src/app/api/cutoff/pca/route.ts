import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { lastDay } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { cutoffExtractionJob } from "@/lib/db/schema";
import { PennylaneClient } from "@/lib/integrations/pennylane/client";
import {
  advancePca,
  DEFAULT_ISSUED_MONTHS,
  newPcaState,
  type PcaJobState,
} from "@/lib/integrations/pennylane/cutoff-pca/extraction";
import { pennylaneConfig } from "@/lib/server/env";
import { requireEditor, requireUser } from "@/lib/server/session";

export const maxDuration = 300;

const monthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);

/**
 * Extraction PCA par lots (POST) puis lecture des lignes par pages (GET).
 * Chaque POST avance d'un lot borné en temps et en appels (≈ 25 s) ; le navigateur
 * relance avec l'identifiant renvoyé jusqu'à `complete`, ce qui alimente la barre
 * de progression. Un lot en erreur conserve son avancement : relancer reprend.
 */
export async function POST(request: Request) {
  const user = await requireEditor();
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return Response.json({ error: "Origine refusée." }, { status: 403 });
  let jobId: string | undefined;
  try {
    const input = z
      .object({
        month: monthSchema,
        id: z.uuid().optional(),
        /** Fenêtre d'émission en mois avant la clôture (0 = aucune borne basse). */
        issuedMonths: z.number().int().min(0).max(120).default(DEFAULT_ISSUED_MONTHS),
      })
      .parse(await request.json());
    const db = await getDb();
    const client = new PennylaneClient();
    let job: typeof cutoffExtractionJob.$inferSelect;
    if (input.id) {
      const [found] = await db
        .select()
        .from(cutoffExtractionJob)
        .where(
          and(
            eq(cutoffExtractionJob.id, input.id),
            eq(cutoffExtractionJob.action, "PCA"),
            eq(cutoffExtractionJob.month, input.month),
          ),
        );
      if (!found) throw new Error("Extraction introuvable.");
      job = found;
    } else {
      const company = await client.getCurrentCompany();
      const state = newPcaState({
        company: company.id,
        month: input.month,
        closingDate: lastDay(input.month),
        issuedMonths: input.issuedMonths,
      });
      state.stats.requests = 1;
      [job] = await db
        .insert(cutoffExtractionJob)
        .values({
          action: "PCA",
          month: input.month,
          status: "running",
          phase: "listing",
          state,
          actor: user.email,
        })
        .returning();
    }
    jobId = job.id;
    const previous = job.state as PcaJobState;
    if (previous.version !== 2) throw new Error("Extraction obsolète : relancez-la depuis le début.");
    if (previous.company !== client.config.companyId) throw new Error("La société Pennylane a changé.");
    if (job.status === "done") {
      return Response.json({
        id: job.id,
        complete: true,
        summary: previous.summary,
        warnings: previous.warnings,
        rows: previous.rows.length,
      });
    }
    const { state, progress, error } = await advancePca({ db, reader: client, state: previous });
    const phase = state.phase;
    const [saved] = await db
      .update(cutoffExtractionJob)
      .set({
        state,
        phase,
        progress,
        status: phase === "done" ? "done" : "running",
        updatedAt: new Date(),
      })
      .where(and(eq(cutoffExtractionJob.id, job.id), eq(cutoffExtractionJob.updatedAt, job.updatedAt)))
      .returning({ id: cutoffExtractionJob.id });
    if (!saved) throw new Error("Un autre appel a avancé cette extraction. Réessayez.");
    if (error) return Response.json({ error, id: job.id, progress }, { status: 400 });
    return Response.json({
      id: job.id,
      complete: phase === "done",
      progress,
      summary: state.summary,
      warnings: state.warnings,
      rows: state.rows.length,
    });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Extraction PCA impossible.", id: jobId },
      { status: 400 },
    );
  }
}

export async function GET(request: Request) {
  await requireUser();
  const url = new URL(request.url);
  const id = z.uuid().parse(url.searchParams.get("id"));
  const offset = z.coerce
    .number()
    .int()
    .nonnegative()
    .parse(url.searchParams.get("offset") ?? 0);
  const [job] = await (await getDb())
    .select()
    .from(cutoffExtractionJob)
    .where(and(eq(cutoffExtractionJob.id, id), eq(cutoffExtractionJob.status, "done")));
  if (!job || (job.state as PcaJobState).company !== pennylaneConfig().companyId)
    return Response.json({ error: "Extraction introuvable." }, { status: 404 });
  const rows = (job.state as PcaJobState).rows;
  return Response.json({
    rows: rows.slice(offset, offset + 500),
    next: offset + 500 < rows.length ? offset + 500 : null,
  });
}
