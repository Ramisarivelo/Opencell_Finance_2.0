import "server-only";
import { and, desc, eq, lt, ne, or } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { overdueExtraction } from "@/lib/db/schema";
import { type ExtractionState, toSnapshot } from "./extraction";
import type { OverdueSnapshot } from "./types";

/** Extractions par lots stockées en base entre deux appels du navigateur. */

export class ExtractionConflict extends Error {}

export type ExtractionRun = {
  id: string;
  status: "running" | "complete" | "failed";
  step: number;
  state: ExtractionState;
  error: string | null;
  createdBy: string;
  createdAt: string;
};

function toRun(row: typeof overdueExtraction.$inferSelect): ExtractionRun {
  return {
    id: row.id,
    status: row.status as ExtractionRun["status"],
    step: row.step,
    state: row.state as ExtractionState,
    error: row.error,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createRun(db: Db, state: ExtractionState, actor: string): Promise<ExtractionRun> {
  const [row] = await db
    .insert(overdueExtraction)
    .values({
      companyId: state.companyId,
      asOfDate: state.asOfDate,
      status: "running",
      state,
      createdBy: actor,
    })
    .returning();
  return toRun(row);
}

export async function loadRun(db: Db, id: string): Promise<ExtractionRun | null> {
  const [row] = await db.select().from(overdueExtraction).where(eq(overdueExtraction.id, id));
  return row ? toRun(row) : null;
}

/**
 * Enregistre un lot si personne d'autre n'a avancé l'extraction entre-temps.
 * Une extraction terminée remplace les précédentes de la société.
 */
export async function saveStep(db: Db, run: ExtractionRun, state: ExtractionState): Promise<ExtractionRun> {
  const complete = state.phase === "complete";
  const [row] = await db
    .update(overdueExtraction)
    .set({ state, step: run.step + 1, status: complete ? "complete" : "running", updatedAt: new Date() })
    .where(
      and(
        eq(overdueExtraction.id, run.id),
        eq(overdueExtraction.step, run.step),
        eq(overdueExtraction.status, "running"),
      ),
    )
    .returning();
  if (!row) throw new ExtractionConflict("Extraction déjà avancée par une autre session.");
  if (complete) {
    await db
      .delete(overdueExtraction)
      .where(
        and(
          eq(overdueExtraction.companyId, state.companyId),
          ne(overdueExtraction.id, run.id),
          or(
            ne(overdueExtraction.status, "running"),
            lt(overdueExtraction.createdAt, new Date(Date.now() - 60 * 60_000)),
          ),
        ),
      );
  }
  return toRun(row);
}

export async function failRun(db: Db, id: string, message: string): Promise<void> {
  await db
    .update(overdueExtraction)
    .set({ status: "failed", error: message, updatedAt: new Date() })
    .where(and(eq(overdueExtraction.id, id), eq(overdueExtraction.status, "running")));
}

export type StoredExtraction = {
  id: string;
  createdBy: string;
  createdAt: string;
  snapshot: OverdueSnapshot;
};

/** Dernière extraction complète de la société. */
export async function loadLatestExtraction(db: Db, company: string): Promise<StoredExtraction | null> {
  const [row] = await db
    .select()
    .from(overdueExtraction)
    .where(and(eq(overdueExtraction.companyId, String(company)), eq(overdueExtraction.status, "complete")))
    .orderBy(desc(overdueExtraction.createdAt))
    .limit(1);
  if (!row) return null;
  const run = toRun(row);
  return { id: run.id, createdBy: run.createdBy, createdAt: run.createdAt, snapshot: toSnapshot(run.state) };
}

export async function loadExtraction(db: Db, id: string): Promise<StoredExtraction> {
  const run = await loadRun(db, id);
  if (!run || run.status !== "complete") {
    throw new Error("Extraction introuvable ou incomplète : relancez l'extraction.");
  }
  return { id: run.id, createdBy: run.createdBy, createdAt: run.createdAt, snapshot: toSnapshot(run.state) };
}
