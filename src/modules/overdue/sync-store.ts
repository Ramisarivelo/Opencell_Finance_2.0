import "server-only";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { overdueSyncState } from "@/lib/db/schema";
import type { SyncRun } from "./sync";

/** État persistant de la synchronisation (une ligne par société, verrou optimiste `step`). */

export class SyncConflict extends Error {}

/** Une exécution sans nouvelle de plus de 10 min est considérée comme abandonnée. */
export const STALE_RUN_MS = 10 * 60_000;

export type SyncStateRow = typeof overdueSyncState.$inferSelect;

export async function getSyncState(db: Db, companyId: string): Promise<SyncStateRow | null> {
  const [row] = await db.select().from(overdueSyncState).where(eq(overdueSyncState.companyId, companyId));
  return row ?? null;
}

/**
 * Démarre une exécution, ou rejoint celle en cours (reprise après une coupure,
 * autre onglet) sauf si `force`. Renvoie l'exécution et son compteur de lots.
 */
export async function beginRun(
  db: Db,
  input: { companyId: string; fresh: () => Promise<SyncRun>; actor: string; force?: boolean; now?: Date },
): Promise<{ run: SyncRun; step: number; joined: boolean }> {
  const now = input.now ?? new Date();
  const row = await getSyncState(db, input.companyId);
  if (
    row &&
    !input.force &&
    row.status === "running" &&
    row.run &&
    now.getTime() - row.updatedAt.getTime() < STALE_RUN_MS
  ) {
    return { run: row.run as SyncRun, step: row.step, joined: true };
  }
  const run = await input.fresh();
  const step = (row?.step ?? 0) + 1;
  await db
    .insert(overdueSyncState)
    .values({
      companyId: input.companyId,
      status: "running",
      run,
      step,
      startedBy: input.actor,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: overdueSyncState.companyId,
      set: { status: "running", run, step, error: null, startedBy: input.actor, updatedAt: now },
    });
  return { run, step, joined: false };
}

export async function loadRun(db: Db, companyId: string): Promise<{ run: SyncRun; step: number } | null> {
  const row = await getSyncState(db, companyId);
  return row?.status === "running" && row.run ? { run: row.run as SyncRun, step: row.step } : null;
}

/** Enregistre un lot si personne n'a avancé l'exécution entre-temps. */
export async function saveRun(
  db: Db,
  companyId: string,
  step: number,
  run: SyncRun,
  now = new Date(),
): Promise<number> {
  const updated = await db
    .update(overdueSyncState)
    .set({ run, step: step + 1, error: null, updatedAt: now })
    .where(
      and(
        eq(overdueSyncState.companyId, companyId),
        eq(overdueSyncState.step, step),
        eq(overdueSyncState.status, "running"),
      ),
    )
    .returning({ step: overdueSyncState.step });
  if (updated.length !== 1) throw new SyncConflict("Synchronisation déjà avancée par une autre session.");
  return step + 1;
}

/** Garde l'exécution reprenable : l'erreur est affichée, la progression conservée. */
export async function noteError(db: Db, companyId: string, message: string): Promise<void> {
  await db
    .update(overdueSyncState)
    .set({ error: message })
    .where(and(eq(overdueSyncState.companyId, companyId), eq(overdueSyncState.status, "running")));
}
