import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { lastDay } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { cutoffExtractionJob } from "@/lib/db/schema";
import { PennylaneClient } from "@/lib/integrations/pennylane/client";
import {
  loadBatch,
  mapLines,
  type PcaLoadState,
  stopReason,
} from "@/lib/integrations/pennylane/cutoff-pca/loading";
import type { PennylaneDocument } from "@/lib/integrations/pennylane/cutoff-types";
import { pennylaneConfig } from "@/lib/server/env";
import { requireUser } from "@/lib/server/session";
import type { Row } from "@/modules/cutoff/core/types";
import { readPage } from "@/modules/overdue/extraction";
export const maxDuration = 300;
type JobState = {
  company: string;
  docs: PennylaneDocument[];
  cursor: string | null;
  seen: string[];
  pages: number;
  load: PcaLoadState | null;
  rows: Row[];
  warnings: string[];
};
const monthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
export async function POST(request: Request) {
  const user = await requireUser();
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return Response.json({ error: "Origine refusée." }, { status: 403 });
  try {
    const input = z.object({ month: monthSchema, id: z.uuid().optional() }).parse(await request.json());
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
      const state: JobState = {
        company: company.id,
        docs: [],
        cursor: null,
        seen: [],
        pages: 0,
        load: null,
        rows: [],
        warnings: [],
      };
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
    const state = job.state as JobState;
    if (state.company !== client.config.companyId) throw new Error("La société Pennylane a changé.");
    let phase = job.phase;
    if (job.status !== "done") {
      if (phase === "listing") {
        if (state.pages >= 1000) throw new Error("Limite de pagination atteinte.");
        const seen = new Set(state.seen);
        const page = await readPage(client, "/customer_invoices", {}, state.cursor, seen);
        state.pages++;
        state.cursor = page.next;
        state.seen = [...seen];
        const known = new Set(state.docs.map((d) => d.id));
        for (const raw of page.items) {
          const id = String(raw.id ?? "");
          if (!id || known.has(id)) throw new Error("Facture absente ou répétée dans la pagination.");
          known.add(id);
          const date = String(raw.date ?? raw.issued_at ?? "").slice(0, 10);
          if (!date || date <= lastDay(input.month))
            state.docs.push({
              id,
              documentType: "customer_invoice",
              date: date || null,
              amount: raw.amount === undefined ? null : String(raw.amount),
              currency: String(raw.currency ?? "EUR"),
              raw: { ...raw, _pennylane_endpoint: "customer_invoices" },
            });
        }
        if (!page.next) phase = "details";
      } else {
        const batch = await loadBatch(client, state.docs, state.load, {
          companyId: state.company,
          closingDate: lastDay(input.month),
          limits: { maxRequests: 15, maxSeconds: 20 },
        });
        const stopped = stopReason(state.load, batch.state, batch.progress);
        if (stopped) throw new Error(stopped);
        state.load = batch.state;
        if (!batch.progress.pending) {
          const mapped = mapLines(batch.enriched, lastDay(input.month));
          state.rows = mapped.rows;
          state.warnings = mapped.warnings;
          phase = "done";
        }
      }
      const [saved] = await db
        .update(cutoffExtractionJob)
        .set({ state, phase, status: phase === "done" ? "done" : "running", updatedAt: new Date() })
        .where(and(eq(cutoffExtractionJob.id, job.id), eq(cutoffExtractionJob.updatedAt, job.updatedAt)))
        .returning({ id: cutoffExtractionJob.id });
      if (!saved) throw new Error("Un autre appel a avancé cette extraction. Réessayez.");
    }
    return Response.json({
      id: job.id,
      complete: phase === "done",
      phase,
      invoices: state.docs.length,
      rows: state.rows.length,
      warnings: state.warnings,
    });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Extraction PCA impossible." },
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
  if (!job || (job.state as JobState).company !== pennylaneConfig().companyId)
    return Response.json({ error: "Extraction introuvable." }, { status: 404 });
  const rows = (job.state as JobState).rows;
  return Response.json({
    rows: rows.slice(offset, offset + 500),
    next: offset + 500 < rows.length ? offset + 500 : null,
  });
}
