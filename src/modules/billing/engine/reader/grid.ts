import type ExcelJS from "exceljs";
import { fromExcelSerial, parts } from "@/lib/core/dates";

/**
 * Vue en lecture seule d'un classeur, indépendante d'exceljs.
 *
 * Chaque cellule expose la valeur « affichée » (résultat en cache d'une formule,
 * jamais recalculé), la formule éventuelle et l'erreur Excel éventuelle. Une
 * valeur numérique au format date devient une `Date` UTC, comme openpyxl
 * (`data_only=True`) renvoie un `datetime`.
 */
export type GridValue = string | number | boolean | Date | null;

export type GridCell = {
  value: GridValue;
  /** Texte de la formule (« =J6+J9 ») ou `null`. */
  formula: string | null;
  /** Code d'erreur Excel (« #DIV/0! ») de la cellule ou de son résultat en cache. */
  error: string | null;
};

export type SheetGrid = {
  name: string;
  maxRow: number;
  maxCol: number;
  cell(row: number, col: number): GridCell;
};

export type WorkbookGrid = {
  sheetNames: string[];
  sheet(name: string): SheetGrid;
};

const EMPTY: GridCell = Object.freeze({ value: null, formula: null, error: null }) as GridCell;

/** Lettres de colonne Excel (1 → A, 27 → AA). */
export function columnLetter(col: number): string {
  let n = col;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function address(row: number, col: number): string {
  return `${columnLetter(col)}${row}`;
}

const DATE_TOKENS = /[dmyhs]/i;

/** Format de nombre de type date (« mm-dd-yy », « yyyy\-mm\-dd;@ », « dd/mm/yyyy »…). */
export function isDateFormat(format: string | undefined | null): boolean {
  if (!format) return false;
  // Retire les littéraux entre guillemets, les échappements et les couleurs / conditions.
  const cleaned = format
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "")
    .split(";")[0];
  if (/^general$/i.test(cleaned.trim())) return false;
  return DATE_TOKENS.test(cleaned) && !/^[#0.,%\s]*$/.test(cleaned);
}

function asDate(value: Date): Date {
  return value;
}

function primitive(raw: unknown, numFmt: string | undefined): { value: GridValue; error: string | null } {
  if (raw === null || raw === undefined) return { value: null, error: null };
  if (raw instanceof Date) return { value: asDate(raw), error: null };
  if (typeof raw === "number") {
    if (isDateFormat(numFmt) && Number.isFinite(raw)) {
      const iso = fromExcelSerial(raw);
      const { year, month, day } = parts(iso);
      return { value: new Date(Date.UTC(year, month - 1, day)), error: null };
    }
    return { value: raw, error: null };
  }
  if (typeof raw === "string" || typeof raw === "boolean") return { value: raw, error: null };
  if (typeof raw === "object") {
    const object = raw as Record<string, unknown>;
    if ("error" in object) return { value: null, error: String(object.error) };
    if ("formula" in object || "sharedFormula" in object) {
      return primitive(object.result, numFmt);
    }
    if ("richText" in object && Array.isArray(object.richText)) {
      return {
        value: (object.richText as { text: string }[]).map((part) => part.text).join(""),
        error: null,
      };
    }
    if ("text" in object) return { value: String(object.text), error: null };
  }
  return { value: String(raw), error: null };
}

/** Grille d'une feuille exceljs (toutes les cellules non vides, lues une fois). */
export function gridFromWorksheet(worksheet: ExcelJS.Worksheet): SheetGrid {
  const rows = new Map<number, Map<number, GridCell>>();
  let maxRow = 0;
  let maxCol = 0;
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      // Cellule fusionnée non maîtresse : vide, comme openpyxl.
      if (cell.isMerged && cell.master && cell.master.address !== cell.address) return;
      let raw = cell.value as unknown;
      // exceljs perd un résultat de formule égal à 0 dans `cell.value` (copie filtrée) : il reste dans le modèle.
      if (
        raw &&
        typeof raw === "object" &&
        ("formula" in (raw as object) || "sharedFormula" in (raw as object)) &&
        !("result" in (raw as object))
      ) {
        const result = (cell as unknown as { model?: { result?: unknown } }).model?.result;
        if (result !== undefined) raw = { ...(raw as object), result };
      }
      const isFormula =
        !!raw &&
        typeof raw === "object" &&
        ("formula" in (raw as object) || "sharedFormula" in (raw as object));
      const { value, error } = primitive(raw, cell.numFmt);
      if (value === null && error === null && !isFormula) return;
      let formula: string | null = null;
      if (isFormula) {
        const text = (cell as unknown as { formula?: string }).formula;
        formula = text ? `=${text}` : "=";
      }
      let line = rows.get(rowNumber);
      if (!line) {
        line = new Map();
        rows.set(rowNumber, line);
      }
      line.set(colNumber, { value, formula, error });
      if (rowNumber > maxRow) maxRow = rowNumber;
      if (colNumber > maxCol) maxCol = colNumber;
    });
  });
  return {
    name: worksheet.name,
    maxRow,
    maxCol,
    cell: (row, col) => rows.get(row)?.get(col) ?? EMPTY,
  };
}

export function gridFromWorkbook(workbook: ExcelJS.Workbook): WorkbookGrid {
  const cache = new Map<string, SheetGrid>();
  const sheets = workbook.worksheets;
  return {
    sheetNames: sheets.map((sheet) => sheet.name),
    sheet(name) {
      let grid = cache.get(name);
      if (!grid) {
        const worksheet = sheets.find((sheet) => sheet.name === name);
        if (!worksheet) throw new Error(`Feuille absente : ${name}`);
        grid = gridFromWorksheet(worksheet);
        cache.set(name, grid);
      }
      return grid;
    },
  };
}
