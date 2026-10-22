"use server";
import { getDb } from "@/lib/db";
import { auditLog } from "@/lib/db/schema";
import { requireEditor } from "@/lib/server/session";
import {
  appendLines,
  type BeginInput,
  beginRun,
  commitRun,
  type RevenueLineInput,
} from "./publish/repository";

/** Étape 1 : crée la publication en attente. L'auteur vient de la session. */
export async function publishBegin(input: BeginInput) {
  const user = await requireEditor();
  return beginRun(await getDb(), user.email, input);
}

/** Étape 2 : un bloc de lignes (≤ 500 conseillé), rejouable. */
export async function publishChunk(runId: string, lines: RevenueLineInput[]) {
  const user = await requireEditor();
  return appendLines(await getDb(), user.email, runId, lines);
}

/** Étape 3 : valide la publication (devient active, remplace la précédente du mois). */
export async function publishCommit(runId: string, expectedRows: number) {
  const user = await requireEditor();
  const db = await getDb();
  const result = await commitRun(db, user.email, runId, expectedRows);
  if (!result.already)
    await db.insert(auditLog).values({
      actor: user.email,
      module: "billing",
      action: "revenue.publish",
      entity: "billing_revenue_run",
      entityId: runId,
      after: { rows: result.rowCount, superseded: result.superseded },
    });
  return result;
}
