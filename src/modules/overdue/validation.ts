import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { type IsoDate, isIsoDate } from "@/lib/core/dates";
import type { Db } from "@/lib/db";
import { overdueCorrection, overdueDateChange, overdueInvoice } from "@/lib/db/schema";
import { OverdueError } from "./errors";
import { type PaymentInvoice, writePaymentRows } from "./payment-dates";
import { DEFAULT_RULE_DAYS, expectedDate as ruleDate } from "./rules";
import type { DateChange, InvoiceLine, Origin } from "./types";

/**
 * Validation des dates de paiement attendues. Une transaction par lot :
 *  - `overdue_correction` : date retenue + révision (verrou optimiste) ;
 *  - `overdue_date_change` : journal en ajout seul (acteur = e-mail Entra) ;
 *  - `overdue_payment_date` : table lue par Power BI, mise à jour immédiatement.
 * Une facture avec une ligne dans `overdue_correction` est « Traitée ».
 */

export class ValidationConflict extends OverdueError {}

export type ValidationItem = {
  invoiceId: string;
  expectedDate: IsoDate;
  /** Révision lue par le navigateur (0 si jamais validée). */
  expectedRevision: number;
  origin: Origin;
  ruleDays: number | null;
};

export type ValidationResult = {
  /** Factures dont la date a été (ré)écrite. */
  validated: number;
  /** Factures dont la date validée était déjà identique. */
  unchanged: number;
  /** Lignes écrites dans la table Power BI. */
  paymentRows: number;
  revisions: Record<string, number>;
};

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

const CONFLICT = "Une autre session a modifié une facture. Actualisez la liste avant de valider de nouveau.";

export async function validatePaymentDates(
  db: Db,
  input: { companyId: string; items: ValidationItem[]; actor: string; now?: Date },
): Promise<ValidationResult> {
  const { companyId, actor } = input;
  const now = input.now ?? new Date();
  const items = [...new Map(input.items.map((item) => [item.invoiceId, item])).values()].sort((a, b) =>
    a.invoiceId < b.invoiceId ? -1 : 1,
  );
  if (items.length === 0) return { validated: 0, unchanged: 0, paymentRows: 0, revisions: {} };
  for (const item of items) {
    if (!isIsoDate(item.expectedDate))
      throw new OverdueError("invalidDate", "Une date attendue est vide ou invalide.");
    if (item.origin !== "manual" && item.origin !== "rule")
      throw new OverdueError("invalidOrigin", "Origine de date invalide.");
    if (
      item.origin === "rule" &&
      (item.ruleDays === null || !Number.isInteger(item.ruleDays) || item.ruleDays < 0)
    ) {
      throw new OverdueError("invalidRule", "Délai de la règle invalide.");
    }
  }
  try {
    return await db.transaction(async (tx) => {
      const invoices = await tx
        .select()
        .from(overdueInvoice)
        .where(
          and(
            eq(overdueInvoice.companyId, companyId),
            inArray(
              overdueInvoice.invoiceId,
              items.map((i) => i.invoiceId),
            ),
          ),
        );
      const byId = new Map(invoices.map((row) => [row.invoiceId, row]));
      const result: ValidationResult = { validated: 0, unchanged: 0, paymentRows: 0, revisions: {} };
      for (const item of items) {
        const invoice = byId.get(item.invoiceId);
        if (!invoice) {
          throw new ValidationConflict(
            "invoiceGone",
            "Une facture n'est plus en retard (soldée ou retirée) : actualisez la liste.",
          );
        }
        if (item.expectedDate < invoice.invoiceDate) {
          throw new OverdueError(
            "beforeInvoice",
            `Date attendue antérieure à la facture ${invoice.invoiceNumber}.`,
            {
              invoice: invoice.invoiceNumber,
            },
          );
        }
        const [existing] = await tx
          .select()
          .from(overdueCorrection)
          .where(
            and(eq(overdueCorrection.companyId, companyId), eq(overdueCorrection.invoiceId, item.invoiceId)),
          )
          .for("update");
        const current = existing?.revision ?? 0;
        if (current !== item.expectedRevision) throw new ValidationConflict("conflict", CONFLICT);
        if (existing && existing.expectedDate === item.expectedDate) {
          result.unchanged += 1;
          result.revisions[item.invoiceId] = current;
          continue;
        }
        const revision = current + 1;
        const lines = invoice.lines as InvoiceLine[];
        const source = {
          lines,
          remaining: invoice.remaining,
          dueDate: invoice.dueDate,
          readAt: invoice.syncedAt.toISOString(),
        };
        if (existing) {
          const updated = await tx
            .update(overdueCorrection)
            .set({ expectedDate: item.expectedDate, revision, updatedAt: now, source })
            .where(
              and(
                eq(overdueCorrection.companyId, companyId),
                eq(overdueCorrection.invoiceId, item.invoiceId),
                eq(overdueCorrection.revision, existing.revision),
              ),
            )
            .returning({ revision: overdueCorrection.revision });
          if (updated.length !== 1) throw new ValidationConflict("conflict", CONFLICT);
        } else {
          await tx.insert(overdueCorrection).values({
            companyId,
            invoiceId: item.invoiceId,
            expectedDate: item.expectedDate,
            revision,
            updatedAt: now,
            source,
          });
        }
        await tx.insert(overdueDateChange).values({
          companyId,
          invoiceId: item.invoiceId,
          invoiceNumber: invoice.invoiceNumber,
          previousDate: existing?.expectedDate ?? suggestedDate(invoice.dueDate),
          newDate: item.expectedDate,
          origin: item.origin,
          ruleDays: item.origin === "rule" ? item.ruleDays : null,
          actor,
          changedAt: now,
          revision,
          source,
        });
        result.paymentRows += await writePaymentRows(tx, {
          invoice: toPaymentInvoice(invoice),
          expectedDate: item.expectedDate,
          revision,
          actor,
          validatedAt: now,
        });
        result.revisions[item.invoiceId] = revision;
        result.validated += 1;
      }
      return result;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationConflict("conflict", CONFLICT);
    throw error;
  }
}

/** Date proposée tant que la facture n'est pas validée : échéance + 60 jours. */
export function suggestedDate(dueDate: IsoDate): IsoDate {
  return ruleDate(dueDate, DEFAULT_RULE_DAYS);
}

export function toPaymentInvoice(row: typeof overdueInvoice.$inferSelect): PaymentInvoice {
  return {
    companyId: row.companyId,
    invoiceId: row.invoiceId,
    invoiceNumber: row.invoiceNumber,
    customer: row.customer,
    currency: row.currency,
    dueDate: row.dueDate,
    total: row.total,
    remaining: row.remaining,
    lines: row.lines as InvoiceLine[],
  };
}

/** Journal d'une facture, du plus récent au plus ancien. */
export async function loadInvoiceHistory(
  db: Db,
  companyId: string,
  invoiceId: string,
): Promise<DateChange[]> {
  const rows = await db
    .select()
    .from(overdueDateChange)
    .where(and(eq(overdueDateChange.companyId, companyId), eq(overdueDateChange.invoiceId, invoiceId)))
    .orderBy(overdueDateChange.id);
  return rows
    .map((row) => ({
      id: row.id,
      invoiceId: row.invoiceId,
      invoiceNumber: row.invoiceNumber,
      previousDate: row.previousDate,
      newDate: row.newDate,
      origin: row.origin as Origin,
      ruleDays: row.ruleDays,
      actor: row.actor,
      changedAt: row.changedAt.toISOString(),
      revision: row.revision,
    }))
    .reverse();
}
