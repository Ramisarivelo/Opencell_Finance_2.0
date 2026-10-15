import "server-only";
import { and, eq } from "drizzle-orm";
import { diffDays, type IsoDate } from "@/lib/core/dates";
import type { Db } from "@/lib/db";
import { overdueCorrection, overdueInvoice, overduePaymentDate } from "@/lib/db/schema";
import { isNewInvoice, sortRows } from "./row-state";
import { agingBucket } from "./rules";
import { getSyncState, STALE_RUN_MS } from "./sync-store";
import type { InvoiceLine, OverdueRow, SyncInfo, SyncStats } from "./types";
import { suggestedDate } from "./validation";

/** Données de la page : factures échues (triées par défaut) et état de synchronisation. */
export async function loadOverdueView(
  db: Db,
  companyId: string,
  today: IsoDate,
  nowMs = Date.now(),
): Promise<{ rows: OverdueRow[]; sync: SyncInfo }> {
  const [invoices, corrections, validators, state] = await Promise.all([
    db.select().from(overdueInvoice).where(eq(overdueInvoice.companyId, companyId)),
    db.select().from(overdueCorrection).where(eq(overdueCorrection.companyId, companyId)),
    db
      .select({
        invoiceId: overduePaymentDate.pennylaneInvoiceId,
        by: overduePaymentDate.validatedBy,
        at: overduePaymentDate.validatedAt,
      })
      .from(overduePaymentDate)
      .where(and(eq(overduePaymentDate.companyId, companyId), eq(overduePaymentDate.status, "validated"))),
    getSyncState(db, companyId),
  ]);
  const byCorrection = new Map(corrections.map((c) => [c.invoiceId, c]));
  const byValidation = new Map(validators.map((v) => [v.invoiceId, v]));
  const initialSyncAt = state?.initialSyncAt?.toISOString() ?? null;
  const rows = invoices.map((invoice): OverdueRow => {
    const correction = byCorrection.get(invoice.invoiceId);
    const validation = byValidation.get(invoice.invoiceId);
    const days = diffDays(invoice.dueDate, today);
    return {
      invoiceId: invoice.invoiceId,
      invoiceNumber: invoice.invoiceNumber,
      customer: invoice.customer,
      currency: invoice.currency,
      invoiceDate: invoice.invoiceDate,
      dueDate: invoice.dueDate,
      total: invoice.total,
      remaining: invoice.remaining,
      lines: invoice.lines as InvoiceLine[],
      daysPastDue: days,
      agingBucket: agingBucket(days),
      treatment: correction ? "Traité" : "À traiter",
      expectedDate: correction?.expectedDate ?? suggestedDate(invoice.dueDate),
      revision: correction?.revision ?? 0,
      validatedBy: validation?.by ?? null,
      validatedAt: (validation?.at ?? correction?.updatedAt)?.toISOString() ?? null,
      firstSeenAt: invoice.firstSeenAt.toISOString(),
      isNew: isNewInvoice({
        firstSeenAt: invoice.firstSeenAt.toISOString(),
        initialSyncAt,
        validated: Boolean(correction),
        nowMs,
      }),
    };
  });
  return {
    rows: sortRows(rows),
    sync: {
      lastSyncAt: state?.lastSyncAt?.toISOString() ?? null,
      lastFullSyncAt: state?.lastFullSyncAt?.toISOString() ?? null,
      lastStats: (state?.lastStats as SyncStats | null) ?? null,
      running: state?.status === "running" && nowMs - state.updatedAt.getTime() < STALE_RUN_MS,
      error: state?.status === "running" ? (state.error ?? null) : null,
    },
  };
}
