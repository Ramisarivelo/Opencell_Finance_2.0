import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { IsoDate } from "@/lib/core/dates";
import type { Db } from "@/lib/db";
import { overdueCorrection, overdueDateChange } from "@/lib/db/schema";
import { legacyBalance, legacyRecord, validateEdits } from "./edits";
import { businessDate } from "./rules";
import type {
  Correction,
  CorrectionSource,
  DateChange,
  OriginEntry,
  OverdueLine,
  OverdueSnapshot,
} from "./types";

/**
 * Corrections par facture et journal en ajout seul (port de `OverdueHistory`,
 * base SQLite → Neon). Les copies `.previous.sqlite3` ne sont plus utiles :
 * Neon offre la restauration à un instant donné (PITR).
 */

export class HistoryConflict extends Error {}

const DIGITS = /^\d+$/;

export async function loadCorrections(db: Db, company: string): Promise<Correction[]> {
  const rows = await db
    .select()
    .from(overdueCorrection)
    .where(eq(overdueCorrection.companyId, String(company)))
    .orderBy(overdueCorrection.invoiceId);
  return rows.map((row) => ({
    companyId: row.companyId,
    invoiceId: row.invoiceId,
    expectedDate: row.expectedDate,
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
    source: row.source as CorrectionSource,
  }));
}

export async function loadRevisions(db: Db, company: string): Promise<Record<string, number>> {
  const rows = await db
    .select({ invoiceId: overdueCorrection.invoiceId, revision: overdueCorrection.revision })
    .from(overdueCorrection)
    .where(eq(overdueCorrection.companyId, String(company)));
  return Object.fromEntries(rows.map((row) => [row.invoiceId, row.revision]));
}

/** Journal complet, du plus récent au plus ancien. */
export async function loadHistory(db: Db, company: string): Promise<DateChange[]> {
  const rows = await db
    .select()
    .from(overdueDateChange)
    .where(eq(overdueDateChange.companyId, String(company)))
    .orderBy(desc(overdueDateChange.id));
  return rows.map((row) => ({
    id: row.id,
    companyId: row.companyId,
    invoiceId: row.invoiceId,
    invoiceNumber: row.invoiceNumber,
    previousDate: row.previousDate,
    newDate: row.newDate,
    origin: row.origin as DateChange["origin"],
    ruleDays: row.ruleDays,
    actor: row.actor,
    changedAt: row.changedAt.toISOString(),
    revision: row.revision,
  }));
}

function isUniqueViolation(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error as { code?: string; cause?: unknown } | undefined;
  while (current && !seen.has(current)) {
    if (current.code === "23505") return true;
    seen.add(current);
    current = current.cause as typeof current;
  }
  return false;
}

/** Supprime l'historique des seules factures sélectionnées, à révision inchangée. */
export async function deleteHistory(
  db: Db,
  company: string,
  expectedRevisions: Record<string, number>,
): Promise<number> {
  const companyId = String(company);
  const selected = Object.entries(expectedRevisions);
  if (!DIGITS.test(companyId) || selected.some(([invoice]) => !DIGITS.test(invoice))) {
    throw new Error("Identifiants invalides.");
  }
  if (selected.length === 0) return 0;
  const ids = selected.map(([invoice]) => invoice);
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ invoiceId: overdueCorrection.invoiceId, revision: overdueCorrection.revision })
      .from(overdueCorrection)
      .where(and(eq(overdueCorrection.companyId, companyId), inArray(overdueCorrection.invoiceId, ids)))
      .for("update");
    const current = new Map(rows.map((row) => [row.invoiceId, row.revision]));
    for (const [invoice, expected] of selected) {
      if (current.get(invoice) !== expected) {
        throw new HistoryConflict("Historique modifié depuis la sélection : actualisez avant de supprimer.");
      }
    }
    await tx
      .delete(overdueDateChange)
      .where(and(eq(overdueDateChange.companyId, companyId), inArray(overdueDateChange.invoiceId, ids)));
    await tx
      .delete(overdueCorrection)
      .where(and(eq(overdueCorrection.companyId, companyId), inArray(overdueCorrection.invoiceId, ids)));
    return selected.length;
  });
}

export type SaveInput = {
  original: OverdueLine[];
  edited: OverdueLine[];
  snapshot: Pick<OverdueSnapshot, "companyId" | "readAt" | "asOfDate" | "balances">;
  /** Dernière grille extraite ou enregistrée dans la session. */
  baseline: OverdueLine[];
  expectedRevisions: Record<string, number>;
  origins?: Record<string, OriginEntry>;
  actor?: string | null;
  /** Valide une première fois une date par défaut inchangée. */
  confirmUnregistered?: boolean;
};

/**
 * Enregistre les changements (une transaction par lot). `baseline` empêche une
 * réextraction non restaurée d'écraser les corrections existantes ; une
 * révision différente de celle lue lève `HistoryConflict` et annule le lot.
 */
export async function saveCorrections(
  db: Db,
  input: SaveInput,
): Promise<{ saved: number; revisions: Record<string, number> }> {
  const { original, snapshot, expectedRevisions } = input;
  const frame = validateEdits(original, input.edited);
  // Une date restaurée peut être devenue antérieure à une facture corrigée :
  // seules les données sources de la base de référence sont contrôlées ici.
  if (input.baseline.length !== original.length) {
    throw new Error("Les identifiants et données sources ne peuvent pas être modifiés.");
  }
  validateEdits(
    original,
    input.baseline.map((row, index) => ({ ...row, expectedDate: original[index].expectedDate })),
  );
  const previous = new Map<string, IsoDate>();
  for (const row of input.baseline) {
    const date = businessDate(row.expectedDate);
    const known = previous.get(row.invoiceId);
    if (date === null || (known !== undefined && known !== date)) {
      throw new Error("Dates de référence de sauvegarde incohérentes.");
    }
    previous.set(row.invoiceId, date);
  }
  const company = String(snapshot.companyId);
  if (!DIGITS.test(company)) throw new Error("Identifiant société invalide.");
  if (frame.some((row) => !DIGITS.test(String(row.invoiceId)) || !DIGITS.test(String(row.lineId)))) {
    throw new Error("Identifiants facture/ligne invalides.");
  }
  const lineKeys = new Set(frame.map((row) => `${row.invoiceId}\u0000${row.lineId}`));
  if (lineKeys.size !== frame.length) throw new Error("Lignes de facture dupliquées.");

  const groups = new Map<string, OverdueLine[]>();
  for (const row of frame) {
    const group = groups.get(row.invoiceId);
    if (group) group.push(row);
    else groups.set(row.invoiceId, [row]);
  }
  const candidates = [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .filter(
      ([invoice, group]) =>
        group[0].expectedDate !== previous.get(invoice) ||
        (input.confirmUnregistered && !Object.hasOwn(expectedRevisions, invoice)),
    );
  if (candidates.length === 0) return { saved: 0, revisions: {} };

  try {
    return await db.transaction(async (tx) => {
      const revised: Record<string, number> = {};
      let saved = 0;
      for (const [invoice, group] of candidates) {
        const row = group[0];
        const next = row.expectedDate;
        const [existing] = await tx
          .select()
          .from(overdueCorrection)
          .where(and(eq(overdueCorrection.companyId, company), eq(overdueCorrection.invoiceId, invoice)))
          .for("update");
        let revision = existing ? existing.revision : 0;
        if (existing && existing.expectedDate === next) {
          revised[invoice] = revision;
          continue;
        }
        if (revision !== (expectedRevisions[invoice] ?? 0)) {
          throw new HistoryConflict(
            "Une autre session a modifié une facture. Nouvelle extraction et vérification nécessaires avant enregistrement.",
          );
        }
        const old = existing ? existing.expectedDate : (previous.get(invoice) as IsoDate);
        let [origin, days] = input.origins?.[invoice] ?? ["manual", null];
        if (
          (origin !== "manual" && origin !== "rule") ||
          (origin === "rule" && (typeof days !== "number" || !Number.isInteger(days) || days < 0))
        ) {
          throw new Error("Origine ou délai de prévision invalide.");
        }
        if (origin === "manual") days = null;
        const source: CorrectionSource = {
          lines: group.map(legacyRecord),
          read_at: snapshot.readAt,
          as_of_date: snapshot.asOfDate,
          balance: snapshot.balances.filter((b) => String(b.invoiceId) === invoice).map(legacyBalance),
        };
        const now = new Date();
        revision += 1;
        if (existing) {
          const updated = await tx
            .update(overdueCorrection)
            .set({ expectedDate: next, revision, updatedAt: now, source })
            .where(
              and(
                eq(overdueCorrection.companyId, company),
                eq(overdueCorrection.invoiceId, invoice),
                eq(overdueCorrection.revision, existing.revision),
              ),
            )
            .returning({ revision: overdueCorrection.revision });
          if (updated.length !== 1) throw new HistoryConflict("Une autre session a modifié une facture.");
        } else {
          await tx.insert(overdueCorrection).values({
            companyId: company,
            invoiceId: invoice,
            expectedDate: next,
            revision,
            updatedAt: now,
            source,
          });
        }
        await tx.insert(overdueDateChange).values({
          companyId: company,
          invoiceId: invoice,
          invoiceNumber: String(row.invoiceNumber),
          previousDate: old,
          newDate: next,
          origin,
          ruleDays: days,
          actor: input.actor ?? null,
          changedAt: now,
          revision,
          source,
        });
        revised[invoice] = revision;
        saved += 1;
      }
      return { saved, revisions: revised };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new HistoryConflict(
        "Une autre session a modifié une facture. Nouvelle extraction et vérification nécessaires avant enregistrement.",
      );
    }
    throw error;
  }
}
