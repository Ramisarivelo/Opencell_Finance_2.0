import { z } from "zod";
/** Raw, period-level controls: these totals are NOT invoice/cash totals. */
import { toDecimal, ZERO } from "@/lib/core/money";
import type { RawRow } from "./source-extraction";
export function summarizeSource(rows: RawRow[]) {
  const groups = new Map<
    string,
    {
      source: unknown;
      scenario: unknown;
      currency: unknown;
      rows: number;
      rawAmountExVat: string;
      invalidAmounts: number;
      missingAmounts: number;
    }
  >();
  const missing: Record<string, number> = {};
  const fields = [
    "Invoice ID",
    "Invoice Line ID",
    "End customer",
    "Invoice date",
    "Date paid",
    "Payment status",
    "Due date",
    "Payment terms",
    "Scenario",
    "Currency",
    "Long code",
  ];
  const dates = new Map<string, { min: string; max: string }>();
  for (const row of rows) {
    for (const field of fields)
      if (row[field] == null || row[field] === "") missing[field] = (missing[field] ?? 0) + 1;
    for (const field of ["Invoice date", "Date paid"]) {
      const raw = row[field];
      if (typeof raw === "string" && z.iso.date().safeParse(raw.slice(0, 10)).success) {
        const value = raw.slice(0, 10);
        const previous = dates.get(field);
        dates.set(field, {
          min: previous && previous.min < value ? previous.min : value,
          max: previous && previous.max > value ? previous.max : value,
        });
      }
    }
    const source = row.Source ?? null,
      scenario = row.Scenario ?? null,
      currency = row.Currency ?? null;
    const key = JSON.stringify([source, scenario, currency]);
    const group = groups.get(key) ?? {
      source,
      scenario,
      currency,
      rows: 0,
      rawAmountExVat: "0.00",
      invalidAmounts: 0,
      missingAmounts: 0,
    };
    group.rows++;
    try {
      const amount = toDecimal(row["Base Amount Ex VAT"]);
      if (amount === null) group.missingAmounts++;
      else if (amount.decimalPlaces() > 2) group.invalidAmounts++;
      else group.rawAmountExVat = (toDecimal(group.rawAmountExVat) ?? ZERO).plus(amount).toFixed(2);
    } catch {
      group.invalidAmounts++;
    }
    groups.set(key, group);
  }
  const range = (field: string) => dates.get(field) ?? { min: null, max: null };
  return {
    rawRows: rows.length,
    granularity: "RAW_PERIOD_ROWS_NOT_CASH" as const,
    missing,
    invoiceDate: range("Invoice date"),
    datePaid: range("Date paid"),
    groups: [...groups.values()].sort((a, b) =>
      JSON.stringify([a.source, a.scenario, a.currency]).localeCompare(
        JSON.stringify([b.source, b.scenario, b.currency]),
      ),
    ),
  };
}
