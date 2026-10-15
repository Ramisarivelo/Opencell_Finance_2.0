import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { overduePaymentDate } from "@/lib/db/schema";
import type { InvoiceLine } from "./types";

/**
 * Table d'intégration Power BI `overdue_payment_date` (voir
 * `docs/retards-powerbi.md`) : une ligne par ligne de facture, écrite dans la
 * transaction de validation. Les écritures passent toutes par ce module.
 */

/** Connexion ou transaction Drizzle. */
export type Executor = Pick<Db, "select" | "insert" | "update" | "delete">;

export type PaymentInvoice = {
  companyId: string;
  invoiceId: string;
  invoiceNumber: string;
  customer: string;
  currency: string;
  dueDate: string;
  total: string;
  remaining: string;
  lines: InvoiceLine[];
};

/**
 * Remplace les lignes de la facture. Sans détail de ligne (Pennylane n'en a pas
 * renvoyé), une ligne unique à `invoice_line_id = ''` porte le total TTC (HT
 * inconnu : égal au TTC).
 */
export async function writePaymentRows(
  tx: Executor,
  input: {
    invoice: PaymentInvoice;
    expectedDate: string;
    revision: number;
    actor: string;
    validatedAt: Date;
  },
): Promise<number> {
  const { invoice } = input;
  const lines: InvoiceLine[] =
    invoice.lines.length > 0
      ? invoice.lines
      : [{ lineId: "", amountInclVat: invoice.total, baseAmountExVat: invoice.total }];
  await tx
    .delete(overduePaymentDate)
    .where(
      and(
        eq(overduePaymentDate.companyId, invoice.companyId),
        eq(overduePaymentDate.pennylaneInvoiceId, invoice.invoiceId),
      ),
    );
  await tx.insert(overduePaymentDate).values(
    lines.map((line) => ({
      companyId: invoice.companyId,
      pennylaneInvoiceId: invoice.invoiceId,
      invoiceLineId: line.lineId,
      invoiceId: invoice.invoiceNumber,
      customer: invoice.customer,
      dueDate: invoice.dueDate,
      currency: invoice.currency,
      amountInclVat: line.amountInclVat,
      baseAmountExVat: line.baseAmountExVat,
      invoiceRemaining: invoice.remaining,
      expectedPaymentDate: input.expectedDate,
      revision: input.revision,
      validatedBy: input.actor,
      validatedAt: input.validatedAt,
      status: "validated",
      closedAt: null,
    })),
  );
  return lines.length;
}

/** Facture soldée ou retirée de Pennylane : les lignes restent, marquées `closed`. */
export async function closePaymentRows(
  tx: Executor,
  companyId: string,
  invoiceIds: string[],
  closedAt: Date,
): Promise<void> {
  if (invoiceIds.length === 0) return;
  await tx
    .update(overduePaymentDate)
    .set({ status: "closed", closedAt })
    .where(
      and(
        eq(overduePaymentDate.companyId, companyId),
        inArray(overduePaymentDate.pennylaneInvoiceId, invoiceIds),
        eq(overduePaymentDate.status, "validated"),
      ),
    );
}
