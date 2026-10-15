import type ExcelJS from "exceljs";
import { toDecimal } from "@/lib/core/money";

/**
 * Outils Excel communs (navigateur et Node).
 *
 * Les fichiers importés sont lus dans le NAVIGATEUR : Vercel limite le corps
 * des requêtes à 4,5 Mo, alors que les classeurs MRR dépassent souvent 10 Mo.
 * Seules les données structurées partent ensuite au serveur. Les exports
 * sont aussi générés côté navigateur (limite identique sur les réponses).
 */

export type Workbook = ExcelJS.Workbook;
export type Worksheet = ExcelJS.Worksheet;

export async function loadExcelJs(): Promise<typeof ExcelJS> {
  const mod = await import("exceljs");
  return (mod.default ?? mod) as typeof ExcelJS;
}

export const XLSX_TYPES = [".xlsx", ".xlsm"];

/** Lit un classeur .xlsx/.xlsm (File navigateur ou ArrayBuffer). */
export async function readWorkbook(
  input: File | ArrayBuffer,
  options: { maxBytes?: number } = {},
): Promise<Workbook> {
  const maxBytes = options.maxBytes ?? 100 * 1024 * 1024;
  if (typeof File !== "undefined" && input instanceof File) {
    const name = input.name.toLowerCase();
    if (!XLSX_TYPES.some((ext) => name.endsWith(ext))) {
      throw new Error("Format non pris en charge : utilisez un classeur .xlsx ou .xlsm.");
    }
    if (input.size > maxBytes) {
      throw new Error(`Fichier trop volumineux (maximum ${Math.round(maxBytes / 1024 / 1024)} Mo).`);
    }
  }
  const buffer = typeof File !== "undefined" && input instanceof File ? await input.arrayBuffer() : input;
  const ExcelJs = await loadExcelJs();
  const workbook = new ExcelJs.Workbook();
  try {
    await workbook.xlsx.load(buffer as ArrayBuffer);
  } catch {
    throw new Error("Classeur illisible : vérifiez qu'il s'agit d'un fichier Excel valide et non protégé.");
  }
  return workbook;
}

export async function newWorkbook(): Promise<Workbook> {
  const ExcelJs = await loadExcelJs();
  const workbook = new ExcelJs.Workbook();
  workbook.creator = "Opencell Finance";
  workbook.created = new Date();
  return workbook;
}

export type CellError = { error: string };
export type CellPrimitive = string | number | boolean | Date | null | CellError;

/**
 * Valeur « affichée » d'une cellule : résultat en cache pour une formule
 * (jamais recalculé), texte brut pour un texte enrichi ou un lien.
 */
export function cellValue(cell: ExcelJS.Cell | undefined): CellPrimitive {
  if (!cell) return null;
  return normalizeValue(withZeroResult(cell));
}

/** exceljs perd un résultat de formule égal à 0 dans `cell.value` : on le retrouve dans le modèle. */
function withZeroResult(cell: ExcelJS.Cell): ExcelJS.CellValue {
  const value = cell.value;
  if (
    value &&
    typeof value === "object" &&
    ("formula" in value || "sharedFormula" in value) &&
    !("result" in value)
  ) {
    const result = (cell as unknown as { model?: { result?: ExcelJS.CellFormulaValue["result"] } }).model
      ?.result;
    if (result !== undefined) return { ...value, result } as ExcelJS.CellValue;
  }
  return value;
}

export function normalizeValue(value: ExcelJS.CellValue): CellPrimitive {
  if (value === null || value === undefined) return null;
  if (value instanceof Date || typeof value !== "object") return value as CellPrimitive;
  if ("error" in value) return { error: String(value.error) };
  if ("result" in value) {
    const result = (value as ExcelJS.CellFormulaValue).result;
    return result === undefined ? null : normalizeValue(result as ExcelJS.CellValue);
  }
  if ("formula" in value || "sharedFormula" in value) return null;
  if ("richText" in value) return value.richText.map((part) => part.text).join("");
  if ("text" in value) return String((value as ExcelJS.CellHyperlinkValue).text);
  return String(value);
}

/** `true` si la cellule contient une formule. */
export function isFormula(cell: ExcelJS.Cell | undefined): boolean {
  const value = cell?.value;
  return !!value && typeof value === "object" && ("formula" in value || "sharedFormula" in value);
}

/** `true` si la formule n'a pas de résultat en cache (classeur jamais recalculé). */
export function missingFormulaCache(cell: ExcelJS.Cell | undefined): boolean {
  if (!cell || !isFormula(cell)) return false;
  const result = (withZeroResult(cell) as ExcelJS.CellFormulaValue).result;
  return result === undefined || result === null;
}

export function isCellError(value: CellPrimitive): value is CellError {
  return !!value && typeof value === "object" && !(value instanceof Date) && "error" in value;
}

/** Montant d'une cellule en chaîne décimale exacte, `null` si vide. */
export function cellDecimal(cell: ExcelJS.Cell | undefined): string | null {
  const value = cellValue(cell);
  if (value === null || isCellError(value) || value instanceof Date || typeof value === "boolean")
    return null;
  const decimal = toDecimal(value);
  return decimal === null ? null : decimal.toString();
}

/** Déclenche le téléchargement d'un classeur généré dans le navigateur. */
export async function downloadWorkbook(workbook: Workbook, fileName: string): Promise<void> {
  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(
    new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    fileName,
  );
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** CSV « ; » + BOM UTF-8 (ouverture directe dans Excel FR). */
export function toCsv(rows: (string | number | null | undefined)[][]): Blob {
  const quote = (value: string | number | null | undefined) => {
    if (value === null || value === undefined) return "";
    const text = String(value);
    return /[;"\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const body = rows.map((row) => row.map(quote).join(";")).join("\r\n");
  return new Blob([`﻿${body}`], { type: "text/csv;charset=utf-8" });
}
