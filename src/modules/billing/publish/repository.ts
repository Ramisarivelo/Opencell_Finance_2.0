import { and, count, eq, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/lib/db";
import { type BillingRunOptions, billingRevenueLine, billingRevenueRun } from "@/lib/db/schema";
import { type ColumnKey, REVENUE_COLUMNS } from "../engine/forecast/types";

/**
 * Publication de la Base de facturation vers Neon, en trois temps pilotés par le navigateur :
 * `beginRun` (crée la publication « pending »), `appendLines` (blocs ≤ 500 lignes, idempotents),
 * `commitRun` (vérifie le compte, remplace la publication active du même mois, une transaction).
 * Aucune ligne n'est visible dans `billing_revenue_active` avant le commit.
 */

/** Lignes par INSERT : 36 colonnes × 500 = 18 000 paramètres, sous la limite de 65 535. */
export const INSERT_BATCH = 500;
/** Lignes maximum par appel (borne la taille de la requête HTTP, 4 Mo sur Vercel). */
export const CHUNK_MAX = 1000;

const text = z.string().max(2000).nullable();
const isoDate = z.iso.date().nullable();
const money = z
  .string()
  .regex(/^-?\d{1,16}(\.\d{1,2})?$/)
  .nullable();
const rate = z
  .string()
  .regex(/^-?\d{1,3}(\.\d{1,6})?$/)
  .nullable();

const COLUMN_SCHEMA = { text, date: isoDate, money, rate } as const;

export const lineSchema = z.object({
  lineNo: z.number().int().min(1).max(5_000_000),
  scenario: z.string().min(1).max(40),
  edited: z.boolean(),
  ...(Object.fromEntries(REVENUE_COLUMNS.map((c) => [c.key, COLUMN_SCHEMA[c.type]])) as Record<
    ColumnKey,
    z.ZodNullable<z.ZodString>
  >),
});
export type RevenueLineInput = z.infer<typeof lineSchema>;

export const beginSchema = z.object({
  runId: z.uuid(),
  closingMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  sourceKind: z.enum(["mrr_version", "import"]),
  sourceRef: z.string().min(1).max(300),
  sourceSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  options: z.object({
    scenarios: z.array(z.string().min(1).max(40)).min(1).max(20),
    paymentDelayMode: z.enum(["customer", "global", "model"]),
    strict: z.boolean(),
  }),
  notes: z.string().max(1000).nullable().optional(),
});
export type BeginInput = z.infer<typeof beginSchema>;

export class PublishError extends Error {
  constructor(
    readonly code: "RUN_NOT_FOUND" | "RUN_CLOSED" | "COUNT_MISMATCH" | "FORBIDDEN" | "RUN_CONFLICT",
    message: string,
  ) {
    super(message);
  }
}

/** Crée la publication en attente (idempotent : même identifiant, même auteur → renvoie l'existante). */
export async function beginRun(db: Db, author: string, input: BeginInput) {
  const data = beginSchema.parse(input);
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(billingRevenueRun).where(eq(billingRevenueRun.id, data.runId));
    if (existing) {
      if (existing.createdBy !== author)
        throw new PublishError("FORBIDDEN", "Cette publication appartient à un autre utilisateur.");
      return { runId: existing.id, status: existing.status };
    }
    // Ménage : les publications abandonnées en cours de réception depuis plus d'un jour disparaissent.
    await tx
      .delete(billingRevenueRun)
      .where(
        and(
          eq(billingRevenueRun.status, "pending"),
          lt(billingRevenueRun.createdAt, sql`now() - interval '1 day'`),
        ),
      );
    await tx.insert(billingRevenueRun).values({
      id: data.runId,
      createdBy: author,
      closingMonth: data.closingMonth,
      sourceKind: data.sourceKind,
      sourceRef: data.sourceRef,
      sourceSha256: data.sourceSha256,
      options: data.options as BillingRunOptions,
      status: "pending",
      notes: data.notes ?? null,
    });
    return { runId: data.runId, status: "pending" as const };
  });
}

/** Ajoute un bloc de lignes (idempotent : un numéro de ligne déjà reçu est ignoré). */
export async function appendLines(db: Db, author: string, runId: string, lines: RevenueLineInput[]) {
  const id = z.uuid().parse(runId);
  const parsed = z.array(lineSchema).max(CHUNK_MAX).parse(lines);
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(billingRevenueRun).where(eq(billingRevenueRun.id, id)).for("update");
    if (!run) throw new PublishError("RUN_NOT_FOUND", "Publication introuvable.");
    if (run.createdBy !== author)
      throw new PublishError("FORBIDDEN", "Cette publication appartient à un autre utilisateur.");
    if (run.status !== "pending") throw new PublishError("RUN_CLOSED", "Publication déjà validée.");
    for (let i = 0; i < parsed.length; i += INSERT_BATCH) {
      const batch = parsed.slice(i, i + INSERT_BATCH).map((line) => ({ ...line, runId: id }));
      if (batch.length) await tx.insert(billingRevenueLine).values(batch).onConflictDoNothing();
    }
    const [{ n }] = await tx
      .select({ n: count() })
      .from(billingRevenueLine)
      .where(eq(billingRevenueLine.runId, id));
    return { received: Number(n) };
  });
}

/**
 * Valide la publication : tous les blocs doivent être arrivés. Les publications actives du même
 * mois de clôture passent à `superseded` (jamais supprimées). Idempotent si déjà active.
 */
export async function commitRun(db: Db, author: string, runId: string, expectedRows: number) {
  const id = z.uuid().parse(runId);
  const expected = z.number().int().min(1).parse(expectedRows);
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(billingRevenueRun).where(eq(billingRevenueRun.id, id)).for("update");
    if (!run) throw new PublishError("RUN_NOT_FOUND", "Publication introuvable.");
    if (run.createdBy !== author)
      throw new PublishError("FORBIDDEN", "Cette publication appartient à un autre utilisateur.");
    if (run.status === "active") return { runId: id, rowCount: run.rowCount, superseded: 0, already: true };
    if (run.status === "superseded") throw new PublishError("RUN_CLOSED", "Publication déjà remplacée.");
    const [{ n, edited }] = await tx
      .select({
        n: count(),
        edited: sql<number>`count(*) filter (where ${billingRevenueLine.edited})`,
      })
      .from(billingRevenueLine)
      .where(eq(billingRevenueLine.runId, id));
    if (Number(n) !== expected)
      throw new PublishError("COUNT_MISMATCH", `Lignes reçues ${n}, attendues ${expected}.`);
    const replaced = await tx
      .update(billingRevenueRun)
      .set({ status: "superseded", supersededAt: new Date() })
      .where(
        and(
          eq(billingRevenueRun.closingMonth, run.closingMonth),
          eq(billingRevenueRun.status, "active"),
          ne(billingRevenueRun.id, id),
        ),
      )
      .returning({ id: billingRevenueRun.id });
    await tx
      .update(billingRevenueRun)
      .set({
        status: "active",
        rowCount: Number(n),
        editedRowCount: Number(edited),
        committedAt: new Date(),
      })
      .where(eq(billingRevenueRun.id, id));
    return { runId: id, rowCount: Number(n), superseded: replaced.length, already: false };
  });
}
