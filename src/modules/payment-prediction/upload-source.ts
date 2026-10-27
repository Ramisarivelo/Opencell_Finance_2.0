import "server-only";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import ExcelJS from "exceljs";
import { PredictionSourceError } from "./errors";
import {
  type ExtractedScope,
  type ExtractedSources,
  type RawRow,
  rowsHash,
  SOURCE_COLUMNS,
} from "./source-extraction";

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const VALIDATION_BATCH_ROWS = 5000;
const OPTIONAL_UPLOAD_COLUMNS = new Set([
  "Invoice ID",
  "Invoice Line ID",
  "Key",
  "Date payment expected",
  "Date paid",
  "Due date",
]);
const REQUIRED_UPLOAD_COLUMNS = SOURCE_COLUMNS.filter((column) => !OPTIONAL_UPLOAD_COLUMNS.has(column));
const text = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());
const DATE_COLUMNS = new Set([
  "Invoice date",
  "Date paid",
  "Due date",
  "Date payment expected",
  "Accrual date",
  "Period start date",
  "Period end date",
  "Bad debt transfer date",
]);
function excelValue(value: unknown, header: string): unknown {
  if (!DATE_COLUMNS.has(header)) return value;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number" && Number.isFinite(value))
    return new Date(Date.UTC(1899, 11, 30) + value * 86400000).toISOString().slice(0, 10);
  if (typeof value === "string") {
    const match = /^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/.exec(value.trim());
    if (match)
      return `${match[3].length === 2 ? `20${match[3]}` : match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  }
  return value;
}
function scope(rows: RawRow[]): ExtractedScope {
  return {
    rows,
    expectedRows: rows.length,
    receivedRows: rows.length,
    partitions: rows.length ? 1 : 0,
    sha256: rowsHash(rows),
  };
}
function csvRows(input: string): RawRow[] {
  const lines: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i],
      next = input[i + 1];
    if (ch === '"' && quoted && next === '"') {
      cell += '"';
      i++;
      continue;
    }
    if (ch === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && (ch === "," || ch === ";" || ch === "\t")) {
      row.push(cell);
      cell = "";
      continue;
    }
    if (!quoted && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && next === "\n") i++;
      row.push(cell);
      if (row.some((v) => v.trim())) lines.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    if (row.some((v) => v.trim())) lines.push(row);
  }
  const headers = lines.shift()?.map((v) => v.replace(/^\uFEFF/, "").trim()) ?? [];
  if (!headers.length)
    throw new PredictionSourceError(
      "UPLOAD_EMPTY",
      "Fichier vide.",
      "Fournir un CSV avec une ligne d’en-têtes.",
    );
  return lines.map((values) => Object.fromEntries(headers.map((h, i) => [h, values[i] ?? null])));
}
async function excelRows(buffer: Buffer): Promise<RawRow[]> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buffer]) as never, {
    entries: "emit",
    worksheets: "emit",
    sharedStrings: "cache",
    hyperlinks: "ignore",
    styles: "ignore",
  });
  const values: unknown[][] = [];
  for await (const worksheet of reader as AsyncIterable<{
    name: string;
    [Symbol.asyncIterator](): AsyncIterator<unknown>;
  }>) {
    for await (const row of worksheet as AsyncIterable<{ values: unknown[] }>) {
      values.push((row.values ?? []).slice(1));
    }
    break;
  }
  const headers = (values.shift() ?? []).map((v) => text(v));
  if (!headers.length)
    throw new PredictionSourceError("UPLOAD_EMPTY", "Feuille Excel vide.", "Ajouter une ligne d’en-têtes.");
  return values
    .map((row) => Object.fromEntries(headers.map((h, i) => [h, excelValue(row[i] ?? null, h)])))
    .filter((r) => Object.values(r).some((v) => text(v)));
}
export async function parseUploadedSources(buffer: Buffer, filename: string): Promise<ExtractedSources> {
  if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES)
    throw new PredictionSourceError(
      "UPLOAD_SIZE_LIMIT",
      "Fichier vide ou trop volumineux.",
      "Limiter le fichier à 100 Mo ou utiliser Power BI pour les volumes supérieurs.",
    );
  const lower = filename.toLowerCase();
  const rows = lower.endsWith(".csv")
    ? csvRows(buffer.toString("utf8"))
    : lower.endsWith(".xlsx")
      ? await excelRows(buffer)
      : (() => {
          throw new PredictionSourceError(
            "UPLOAD_FORMAT_INVALID",
            "Format non accepté.",
            "Utiliser .xlsx ou .csv.",
          );
        })();
  const missing = REQUIRED_UPLOAD_COLUMNS.filter((column) => {
    for (let offset = 0; offset < rows.length; offset += VALIDATION_BATCH_ROWS) {
      if (!rows.slice(offset, offset + VALIDATION_BATCH_ROWS).every((row) => column in row)) return true;
    }
    return false;
  });
  if (missing.length)
    throw new PredictionSourceError(
      "UPLOAD_COLUMNS_MISSING",
      `Colonnes absentes : ${missing.join(", ")}.`,
      "Utiliser le modèle Fact_Revenue.",
    );
  const history = rows.filter((r) => ["legacy", "pennylane"].includes(text(r.Source).toLowerCase()));
  const forecast = rows.filter((r) => text(r.Source).toLowerCase() === "forecast");
  if (!history.length && !forecast.length)
    throw new PredictionSourceError(
      "UPLOAD_SOURCE_EMPTY",
      "Aucune ligne Legacy, Pennylane ou Forecast.",
      "Vérifier la colonne Source.",
    );
  return {
    history: scope(history),
    forecast: scope(forecast),
    queries: 0,
    limits: {
      rows: rows.length,
      values: rows.length * SOURCE_COLUMNS.length,
      bytes: buffer.length,
      maxRequests: 0,
      maxTotalRows: rows.length,
    },
  };
}
export function uploadSnapshotId(sources: ExtractedSources): string {
  return `upload:${createHash("sha256").update(`${sources.history.sha256}:${sources.forecast.sha256}`).digest("hex")}`;
}
