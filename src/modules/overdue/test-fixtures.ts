import type { IsoDate } from "@/lib/core/dates";
import { extractOverdue, type PennylaneReader } from "./extraction";
import type { OverdueLine, OverdueSnapshot } from "./types";

/**
 * Client Pennylane simulé des tests (port de la classe `Client` de
 * `legacy/tests/test_overdue.py`) : une facture OPEN-1 de 120 € TTC, deux lignes.
 */
export class FakePennylane implements PennylaneReader {
  calls: string[] = [];
  params: { path: string; params?: Record<string, unknown> }[] = [];
  invoices: Record<string, unknown>[] = [
    {
      id: 1,
      invoice_number: "OPEN-1",
      date: "2026-07-01",
      deadline: "2026-08-01",
      paid: false,
      draft: false,
      currency: "EUR",
      currency_amount: "120",
      remaining_amount_with_tax: "50",
      customer: { id: 3 },
    },
  ];
  lines: Record<string, unknown>[] = [
    { id: 10, currency_amount: "60", currency_tax: "10" },
    { id: 11, currency_amount: "60", currency_tax: "10" },
  ];
  /** Taille de page simulée (pagination par curseur). */
  pageSize = Number.POSITIVE_INFINITY;

  async getCurrentCompany() {
    return { id: "1", name: "Test" };
  }

  async get<T>(path: string, params?: Record<string, unknown>): Promise<T> {
    this.calls.push(path);
    this.params.push({ path, params });
    if (path === "/customers/3") return { id: 3, name: "Client" } as T;
    const items = path === "/customer_invoices" ? this.invoices : this.lines;
    const start = params?.cursor ? Number(params.cursor) : 0;
    const end = Math.min(items.length, start + this.pageSize);
    const more = end < items.length;
    return {
      items: structuredClone(items.slice(start, end)),
      has_more: more,
      next_cursor: more ? String(end) : null,
    } as T;
  }
}

export const TODAY: IsoDate = "2026-10-08";

export function snapshot(client = new FakePennylane(), today = TODAY): Promise<OverdueSnapshot> {
  return extractOverdue(client, today);
}

/** Grille avec la même date attendue sur toutes les lignes. */
export function allDates(rows: OverdueLine[], date: IsoDate): OverdueLine[] {
  return rows.map((row) => ({ ...row, expectedDate: date }));
}
