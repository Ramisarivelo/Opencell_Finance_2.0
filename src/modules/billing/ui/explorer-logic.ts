import { isIsoDate } from "@/lib/core/dates";
import { D, toDecimal } from "@/lib/core/money";
import { type ColumnKey, type ForecastRow, REVENUE_COLUMNS } from "../engine/forecast/types";

/** Logique pure de l'explorateur de lignes générées : édition, validation, diff, filtres, tri. */

export type CellEdits = Partial<Record<ColumnKey, string | null>>;
export type Edits = Record<string, CellEdits>;

/** Colonnes modifiables et leur type de saisie. */
export const EDITABLE: Partial<Record<ColumnKey, "money" | "rate" | "date" | "text">> = {
  baseAmountExVat: "money",
  vatRate: "rate",
  dueDate: "date",
  datePaymentExpected: "date",
  datePaid: "date",
  paymentTerms: "text",
  paymentStatus: "text",
  billableCustomer: "text",
  revenueCategory: "text",
  revenueSubCategory: "text",
  dealStatus: "text",
  salesStatus: "text",
  note: "text",
};
/** Colonnes recalculées quand le montant HT ou le taux changent. */
const DERIVED: ColumnKey[] = ["amountVat", "amountIncVat"];

export type CellError = "amount" | "rate" | "date" | "dateBeforeInvoice" | "tooLong" | "required";
export type CellResult = { ok: true; value: string | null } | { ok: false; error: CellError };

function safeDecimal(value: string) {
  try {
    return toDecimal(value.replace(",", "."));
  } catch {
    return null;
  }
}

const ids = new WeakMap<ForecastRow, string>();

/** Identifiant stable d'une ligne : scénario + décision + rang (une décision peut produire plusieurs lignes). */
export function rowId(row: Pick<ForecastRow, "scenario" | "decisionId">): string {
  return ids.get(row as ForecastRow) ?? `${row.scenario}|${row.decisionId}|0`;
}

/** Numérote les lignes d'un résultat (idempotent). */
export function assignIds(forecasts: Record<string, ForecastRow[]>) {
  for (const rows of Object.values(forecasts)) {
    const seen = new Map<string, number>();
    for (const row of rows) {
      if (ids.has(row)) continue;
      const base = `${row.scenario}|${row.decisionId}`;
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      ids.set(row, `${base}|${n}`);
    }
  }
}

/** Valide et normalise la saisie d'une cellule (chaîne vide = vide). */
export function validateCell(key: ColumnKey, raw: string, row?: ForecastRow): CellResult {
  const type = EDITABLE[key];
  const value = raw.trim();
  if (!type) return { ok: false, error: "required" };
  if (value === "") {
    // Le montant HT est obligatoire ; les autres champs peuvent être vidés.
    return key === "baseAmountExVat" ? { ok: false, error: "required" } : { ok: true, value: null };
  }
  if (type === "money") {
    const n = safeDecimal(value);
    if (n === null) return { ok: false, error: "amount" };
    return { ok: true, value: n.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2) };
  }
  if (type === "rate") {
    const n = safeDecimal(value);
    if (n === null || n.lt(0) || n.gt(1)) return { ok: false, error: "rate" };
    return { ok: true, value: n.toString() };
  }
  if (type === "date") {
    if (!isIsoDate(value)) return { ok: false, error: "date" };
    if (key === "datePaymentExpected" && row?.periodStartDate && value < row.periodStartDate)
      return { ok: false, error: "dateBeforeInvoice" };
    return { ok: true, value };
  }
  if (value.length > 500) return { ok: false, error: "tooLong" };
  return { ok: true, value };
}

/** Ligne avec ses modifications ; TVA et TTC recalculés depuis HT et taux. */
export function applyEdits(row: ForecastRow, edits: CellEdits | undefined): ForecastRow {
  if (!edits) return row;
  const next = { ...row, ...edits } as ForecastRow;
  const id = ids.get(row);
  if (id) ids.set(next, id);
  const rate = toDecimal(next.vatRate);
  const base = toDecimal(next.baseAmountExVat);
  if (base !== null && rate !== null && ("baseAmountExVat" in edits || "vatRate" in edits)) {
    const vat = base.times(rate).toDecimalPlaces(2, D.ROUND_HALF_UP);
    next.amountVat = vat.toFixed(2);
    next.amountIncVat = base.plus(vat).toFixed(2);
  }
  return next;
}

/** Modifie une cellule ; une valeur égale à l'originale retire la modification. */
export function setCell(edits: Edits, original: ForecastRow, key: ColumnKey, value: string | null): Edits {
  const id = rowId(original);
  const cell = { ...(edits[id] ?? {}) };
  if ((original[key] ?? null) === value) delete cell[key];
  else cell[key] = value;
  const next = { ...edits };
  if (Object.keys(cell).length) next[id] = cell;
  else delete next[id];
  return next;
}

export function resetCell(edits: Edits, id: string, key: ColumnKey): Edits {
  const cell = { ...(edits[id] ?? {}) };
  delete cell[key];
  const next = { ...edits };
  if (Object.keys(cell).length) next[id] = cell;
  else delete next[id];
  return next;
}

export function resetRow(edits: Edits, id: string): Edits {
  const next = { ...edits };
  delete next[id];
  return next;
}

/** Une cellule dérivée (TVA, TTC) est signalée « modifiée » quand HT ou taux le sont. */
export function isCellEdited(edits: CellEdits | undefined, key: ColumnKey): boolean {
  if (!edits) return false;
  if (key in edits) return true;
  return DERIVED.includes(key) && ("baseAmountExVat" in edits || "vatRate" in edits);
}

export function diffCount(edits: Edits): { rows: number; cells: number } {
  const rows = Object.values(edits);
  return { rows: rows.length, cells: rows.reduce((n, cell) => n + Object.keys(cell).length, 0) };
}

/** Ne garde que les modifications dont la ligne existe encore après une régénération. */
export function pruneEdits(edits: Edits, forecasts: Record<string, ForecastRow[]>): Edits {
  assignIds(forecasts);
  const alive = new Set(Object.values(forecasts).flatMap((rows) => rows.map(rowId)));
  return Object.fromEntries(Object.entries(edits).filter(([id]) => alive.has(id)));
}

/** Prévisions finales (modifications appliquées), par scénario. */
export function effectiveForecasts(
  forecasts: Record<string, ForecastRow[]>,
  edits: Edits,
): Record<string, ForecastRow[]> {
  return Object.fromEntries(
    Object.entries(forecasts).map(([code, rows]) => [
      code,
      rows.map((row) => applyEdits(row, edits[rowId(row)])),
    ]),
  );
}

export type ExplorerItem = { id: string; scenario: string; row: ForecastRow };

export function explorerItems(forecasts: Record<string, ForecastRow[]>, edits: Edits): ExplorerItem[] {
  assignIds(forecasts);
  return Object.entries(forecasts).flatMap(([scenario, rows]) =>
    rows.map((row) => ({ id: rowId(row), scenario, row: applyEdits(row, edits[rowId(row)]) })),
  );
}

export type Filters = { scenario: string; customer: string; status: string; month: string };
export const NO_FILTERS: Filters = { scenario: "", customer: "", status: "", month: "" };
export type Sort = { key: ColumnKey; dir: "asc" | "desc" } | null;

export function queryItems(items: ExplorerItem[], filters: Filters, sort: Sort): ExplorerItem[] {
  const customer = filters.customer.trim().toLowerCase();
  const out = items.filter(
    (item) =>
      (!filters.scenario || item.scenario === filters.scenario) &&
      (!filters.status || item.row.status === filters.status) &&
      (!filters.month || item.row.periodStartDate?.startsWith(filters.month)) &&
      (!customer ||
        `${item.row.endCustomer ?? ""} ${item.row.billableCustomer ?? ""}`.toLowerCase().includes(customer)),
  );
  if (!sort) return out;
  const type = REVENUE_COLUMNS.find((c) => c.key === sort.key)?.type;
  const factor = sort.dir === "asc" ? 1 : -1;
  return [...out].sort((a, b) => {
    const x = a.row[sort.key];
    const y = b.row[sort.key];
    if (x === y) return 0;
    if (x === null || x === "") return 1;
    if (y === null || y === "") return -1;
    if (type === "money" || type === "rate")
      return (toDecimal(x)?.comparedTo(toDecimal(y) ?? 0) ?? 0) * factor;
    return String(x).localeCompare(String(y)) * factor;
  });
}

/** Total HT des lignes affichées (Decimal, 2 décimales). */
export function totalExVat(items: ExplorerItem[]): string {
  return items.reduce((sum, item) => sum.plus(toDecimal(item.row.baseAmountExVat) ?? 0), new D(0)).toFixed(2);
}
