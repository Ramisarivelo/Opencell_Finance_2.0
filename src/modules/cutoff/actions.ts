"use server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { lastDay } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { auditLog, cutoffDraft } from "@/lib/db/schema";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { requireUser } from "@/lib/server/session";
import { checkBalance } from "./core/journal";
import type { ActionCode, Row } from "./core/types";
import { buildVatReferential } from "./core/vat";
import { engines } from "./engines";

const actionSchema = z.enum(["PCA", "FAE", "AAE", "CCA", "FNP"]);
const monthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
export async function cutoffState(action: ActionCode, month: string) {
  await requireUser();
  actionSchema.parse(action);
  monthSchema.parse(month);
  const db = await getDb();
  const [draft] = await db
    .select()
    .from(cutoffDraft)
    .where(and(eq(cutoffDraft.action, action), eq(cutoffDraft.month, month)));
  const facts = await loadFactRevenue(db);
  return {
    rows: (draft?.payload as { rows: Row[] } | undefined)?.rows ?? [],
    revision: draft?.revision ?? 0,
    vat: buildVatReferential(facts.lines),
    snapshot: facts.snapshot,
  };
}
export async function saveCutoff(action: ActionCode, month: string, revision: number, rows: Row[]) {
  const user = await requireUser();
  actionSchema.parse(action);
  monthSchema.parse(month);
  z.number().int().nonnegative().parse(revision);
  const parsed = z
    .array(z.record(z.string().max(120), z.string().max(3000).nullable()))
    .max(20000)
    .parse(rows);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const where = and(eq(cutoffDraft.action, action), eq(cutoffDraft.month, month));
    const [before] = await tx.select().from(cutoffDraft).where(where).for("update");
    if ((before?.revision ?? 0) !== revision)
      throw new Error("Ce brouillon a été modifié entre-temps. Rechargez avant d'enregistrer.");
    const values = {
      action,
      month,
      revision: revision + 1,
      payload: { rows: parsed },
      updatedBy: user.email,
      updatedAt: new Date(),
    };
    if (before) await tx.update(cutoffDraft).set(values).where(where);
    else await tx.insert(cutoffDraft).values(values);
    await tx.insert(auditLog).values({
      actor: user.email,
      module: "cutoff",
      action: "draft.save",
      entity: action,
      entityId: month,
      before: before?.payload,
      after: values.payload,
    });
  });
  return { revision: revision + 1 };
}
export async function simulateCutoff(action: ActionCode, month: string) {
  const user = await requireUser();
  const state = await cutoffState(action, month);
  const engine = engines[action];
  const context = { month, closingDate: lastDay(month), vat: state.vat };
  const computed = engine.compute(state.rows, context);
  const validation = engine.validate(computed, context);
  const journal = engine.buildJournal(computed, context, validation);
  const balance = checkBalance(journal.lines);
  if (!journal.exportAllowed || !balance.balanced || !journal.lines.length)
    throw new Error("Corrigez les contrôles avant la simulation.");
  await (await getDb()).insert(auditLog).values({
    actor: user.email,
    module: "cutoff",
    action: "simulation",
    entity: action,
    entityId: month,
    after: { revision: state.revision, balance, lines: journal.lines },
  });
  return {
    message: `Simulation : ${journal.lines.length} lignes équilibrées. Aucune écriture envoyée à Pennylane.`,
    balance,
  };
}
