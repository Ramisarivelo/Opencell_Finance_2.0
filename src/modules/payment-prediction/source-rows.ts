/** Lignes sources au format des colonnes Fact_Revenue, quelle que soit leur origine en base. */
import { createHash } from "node:crypto";

export type RawRow = Record<string, unknown>;
export const SOURCE_COLUMNS = [
  "Invoice ID",
  "Invoice Line ID",
  "Key",
  "End customer",
  "Billable customer",
  "Invoice date",
  "Date paid",
  "Due date",
  "Payment status",
  "Payment terms",
  "Period start date",
  "Period end date",
  "Project",
  "Long code",
  "Short code",
  "Revenue category",
  "Revenue sub-category",
  "Scenario",
  "Source",
  "TransType",
  "Period",
  "Currency",
  "Base Amount Ex VAT",
  "Date payment expected",
] as const;
export type ExtractedScope = {
  rows: RawRow[];
  expectedRows: number;
  receivedRows: number;
  partitions: number;
  sha256: string;
};
export type ExtractedSources = {
  history: ExtractedScope;
  forecast: ExtractedScope;
};

export function rowsHash(rows: RawRow[]): string {
  // L'ordre des clés et des lignes ne doit pas changer l'empreinte du contenu.
  const canonical = rows
    .map((row) =>
      JSON.stringify(
        Object.fromEntries(
          Object.keys(row)
            .sort()
            .map((k) => [k, row[k]]),
        ),
      ),
    )
    .sort();
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function sourceScope(rows: RawRow[]): ExtractedScope {
  return {
    rows,
    expectedRows: rows.length,
    receivedRows: rows.length,
    partitions: rows.length ? 1 : 0,
    sha256: rowsHash(rows),
  };
}
