import type { IsoDate } from "@/lib/core/dates";
import { businessDate } from "./rules";
import type { InvoiceBalance, OverdueLine } from "./types";

/** Libellé de la colonne modifiable (format Power BI / Excel conservé). */
export const EXPECTED = "Date payment expected";

/** Colonnes de la grille « Overdue invoices » (ordre de l'ancienne application). */
export const COLUMNS = [
  "Invoice ID",
  "Invoice Line ID",
  "Amount Incl VAT",
  "Base Amount Ex VAT",
  "Invoice date",
  "Due date",
  "Billable customer",
  EXPECTED,
  "Currency",
  "Days past due",
  "Aging bucket",
  "Pennylane Invoice ID",
] as const;

const FIXED_FIELDS = [
  "invoiceNumber",
  "lineId",
  "amountInclVat",
  "baseAmountExVat",
  "invoiceDate",
  "dueDate",
  "customer",
  "currency",
  "daysPastDue",
  "agingBucket",
  "invoiceId",
] as const satisfies readonly (keyof OverdueLine)[];

/**
 * Contrôle d'une grille modifiée (port de `validate_edits`) : seules les dates
 * attendues changent, elles sont valides, postérieures à la facture et
 * identiques sur toutes les lignes d'une facture.
 */
export function validateEdits(original: OverdueLine[], edited: OverdueLine[]): OverdueLine[] {
  const same =
    original.length === edited.length &&
    original.every((row, index) => FIXED_FIELDS.every((field) => row[field] === edited[index][field]));
  if (!same) throw new Error("Les identifiants et données sources ne peuvent pas être modifiés.");
  const result = edited.map((row) => ({ ...row, expectedDate: businessDate(row.expectedDate) as IsoDate }));
  if (result.some((row) => row.expectedDate === null)) {
    throw new Error("Une date attendue est vide ou invalide.");
  }
  if (result.some((row) => row.expectedDate < row.invoiceDate)) {
    throw new Error("Date attendue antérieure à la facture.");
  }
  const perInvoice = new Map<string, IsoDate>();
  for (const row of result) {
    const known = perInvoice.get(row.invoiceId);
    if (known !== undefined && known !== row.expectedDate) {
      throw new Error("Plusieurs dates attendues pour une même facture : harmonisez ses lignes.");
    }
    perInvoice.set(row.invoiceId, row.expectedDate);
  }
  return result;
}

/** Date attendue par facture (première ligne), dans l'ordre d'apparition. */
export function datesByInvoice(rows: OverdueLine[]): Map<string, IsoDate> {
  const out = new Map<string, IsoDate>();
  for (const row of rows) if (!out.has(row.invoiceId)) out.set(row.invoiceId, row.expectedDate);
  return out;
}

/** Grille obtenue en appliquant une date par facture aux lignes d'origine. */
export function withInvoiceDates(rows: OverdueLine[], dates: Record<string, IsoDate>): OverdueLine[] {
  return rows.map((row) =>
    Object.hasOwn(dates, row.invoiceId) ? { ...row, expectedDate: dates[row.invoiceId] } : row,
  );
}

/** Ligne au format de l'ancienne application (clés anglaises), pour l'historique et Excel. */
export function legacyRecord(row: OverdueLine): Record<string, string | number> {
  return {
    "Invoice ID": row.invoiceNumber,
    "Invoice Line ID": row.lineId,
    "Amount Incl VAT": row.amountInclVat,
    "Base Amount Ex VAT": row.baseAmountExVat,
    "Invoice date": row.invoiceDate,
    "Due date": row.dueDate,
    "Billable customer": row.customer,
    [EXPECTED]: row.expectedDate,
    Currency: row.currency,
    "Days past due": row.daysPastDue,
    "Aging bucket": row.agingBucket,
    "Pennylane Invoice ID": row.invoiceId,
  };
}

export function legacyBalance(balance: InvoiceBalance): Record<string, string> {
  return {
    "Pennylane Invoice ID": balance.invoiceId,
    "Invoice ID": balance.invoiceNumber,
    "Billable customer": balance.customer,
    Currency: balance.currency,
    "Remaining Amount with VAT": balance.remaining,
  };
}
