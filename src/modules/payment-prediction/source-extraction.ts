/** Counted, disjoint DAX partitioning. No DB write or prediction. */
import { createHash } from "node:crypto";
import { PredictionSourceError } from "./errors";
export type RawRow = Record<string, unknown>;
export type QueryRunner = (query: string) => Promise<RawRow[]>;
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
const PARTITION_COLUMNS = [
  "Key",
  "Invoice ID",
  "Invoice Line ID",
  "Long code",
  "Scenario",
  "Period",
  "Invoice date",
];
export const TABLE = "'Fact_Revenue'";
export const literal = (s: string) => `"${s.replaceAll('"', '""')}"`;
const col = (s: string) => `${TABLE}[${s}]`;
export const SCOPES = {
  history: `LOWER(TRIM(${col("Source")})) IN { "legacy", "pennylane" }`,
  forecast: `LOWER(TRIM(${col("Source")})) = "forecast"`,
};
export const countQuery = (filter: string) =>
  `EVALUATE ROW("n", COALESCE(COUNTROWS(FILTER(${TABLE}, ${filter})), 0))`;
export const dataQuery = (filter: string) =>
  `EVALUATE SELECTCOLUMNS(FILTER(${TABLE}, ${filter}), ${SOURCE_COLUMNS.map((c) => `${literal(c)}, ${col(c)}`).join(", ")})`;
export type ExtractionLimits = {
  rows: number;
  values: number;
  bytes: number;
  maxRequests: number;
  maxTotalRows: number;
};
export const DEFAULT_LIMITS: ExtractionLimits = {
  rows: 20_000,
  values: 800_000,
  bytes: 12_000_000,
  maxRequests: 20_000,
  maxTotalRows: 2_000_000,
};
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
  queries: number;
  limits: ExtractionLimits;
};
const fail = (code: string, text: string): never => {
  throw new PredictionSourceError(
    code,
    text,
    "Vérifier le schéma, les partitions et la stabilité du modèle avant de relancer l’extraction complète.",
  );
};

export function rowsHash(rows: RawRow[]): string {
  // Key order and extraction order must not change a content signature.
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

export async function extractPredictionSources(
  run: QueryRunner,
  options: Partial<ExtractionLimits> = {},
): Promise<ExtractedSources> {
  const limits = { ...DEFAULT_LIMITS, ...options };
  if (
    Object.values(limits).some((n) => !Number.isSafeInteger(n) || n <= 0) ||
    limits.rows >= 100_000 ||
    limits.values >= 1_000_000 ||
    limits.bytes >= 15_000_000
  )
    fail("INVALID_LIMITS", "Limites techniques non sûres.");
  let queries = 0;
  let expectedTotal = 0;
  const ask = async (query: string) => {
    if (++queries > limits.maxRequests)
      fail("QUERY_BUDGET", "Budget de requêtes atteint ; extraction annulée sans résultat partiel.");
    return run(query);
  };
  const count = async (filter: string): Promise<number> => {
    const rows = await ask(countQuery(filter));
    const n = rows[0]?.n;
    if (rows.length !== 1 || typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
      fail("INVALID_COUNT", "Effectif Power BI absent ou illisible.");
    return n as number;
  };
  const scope = async (base: string): Promise<ExtractedScope> => {
    const expected = await count(base);
    expectedTotal += expected;
    if (expectedTotal > limits.maxTotalRows)
      fail(
        "ROW_BUDGET",
        "Le périmètre dépasse le budget mémoire configuré ; aucune ligne n’est supprimée pour contourner cette limite.",
      );
    let partitions = 0;
    const collect = async (filter: string, n: number, dimension = 0, length = 1): Promise<RawRow[]> => {
      if (n === 0) return [];
      if (n < limits.rows && n * SOURCE_COLUMNS.length < limits.values) {
        try {
          const rows = await ask(dataQuery(filter));
          if (rows.length === n && Buffer.byteLength(JSON.stringify(rows), "utf8") < limits.bytes) {
            partitions++;
            return rows;
          }
        } catch (error) {
          // Only explicit size/truncation errors may cause subdivision.
          if (
            !(error instanceof PredictionSourceError) ||
            !["RESPONSE_TOO_LARGE", "TRUNCATED_RESPONSE"].includes(error.code)
          )
            throw error;
        }
      }
      if (dimension >= PARTITION_COLUMNS.length)
        fail("UNSPLITTABLE_SCOPE", "Un lot ne peut pas être extrait intégralement, même après subdivision.");
      const column = col(PARTITION_COLUMNS[dimension]);
      const expression = `COALESCE(LEFT(CONVERT(${column}, STRING), ${length}), "")`;
      const groups = await ask(
        `EVALUATE DISTINCT(SELECTCOLUMNS(FILTER(${TABLE}, ${filter}), "p", ${expression}))`,
      );
      if (groups.length === 0 || groups.length >= limits.rows)
        fail("INVALID_PARTITION", "Liste de partitions vide ou trop volumineuse.");
      const values = groups.map((r) => r.p ?? "");
      if (values.some((v) => typeof v !== "string") || new Set(values).size !== values.length)
        fail("INVALID_PARTITION", "Liste de partitions invalide.");
      if (values.length === 1) {
        // No reduction: try a finer prefix, then the next dimension.
        return length < 64 && String(values[0]).length >= length
          ? collect(filter, n, dimension, length + 1)
          : collect(filter, n, dimension + 1, 1);
      }
      const chunks: RawRow[] = [];
      let sum = 0;
      for (const value of values as string[]) {
        const child = `(${filter}) && ${expression} = ${literal(value)}`;
        const childCount = await count(child);
        sum += childCount;
        const rows = await collect(child, childCount, dimension, length + 1);
        for (const row of rows) chunks.push(row);
      }
      if (sum !== n || chunks.length !== n)
        fail("PARTITION_COUNT_MISMATCH", "Les partitions ne couvrent pas exactement le périmètre.");
      return chunks;
    };
    const rows = await collect(base, expected);
    const after = await count(base);
    if (after !== expected || rows.length !== expected)
      fail("SOURCE_CHANGED", "Effectif modifié pendant l’extraction.");
    return { rows, expectedRows: expected, receivedRows: rows.length, partitions, sha256: rowsHash(rows) };
  };
  const history = await scope(SCOPES.history);
  const forecast = await scope(SCOPES.forecast);
  // Recheck both roots after both streams, not just after each stream.
  if (
    (await count(SCOPES.history)) !== history.expectedRows ||
    (await count(SCOPES.forecast)) !== forecast.expectedRows
  )
    fail("SOURCE_CHANGED", "Effectifs modifiés entre historique et Forecast.");
  return { history, forecast, queries, limits };
}
