import type ExcelJS from "exceljs";
import { type IsoDate, isIsoDate } from "@/lib/core/dates";
import { newWorkbook, type Workbook } from "@/lib/excel/workbook";
import { cleanText, parseDate, roundMoney, toDec } from "./parsing";
import type { Balance, JournalLine } from "./types";

/**
 * Mise en forme commune des exports Excel de cut-off, identique à
 * l'ancienne application (`export/excel.py`) : en-tête orange F52401 en
 * Calibri gras blanc, volets figés en A2, quadrillage masqué, totaux en gras
 * sur fond rosé (ou jaune pour CCA/FNP), écritures jaunes et contrepartie grise.
 */

export const HEADER_FILL = "FFF52401";
export const HEADER_FONT = "FFFFFFFF";
export const TOTAL_FONT = "FF1A1416";
export const TOTAL_FILL_ROSE = "FFFFF1F1";
export const YELLOW_FILL = "FFFFF2CC";
export const GREY_FILL = "FFE7E6E6";
export const MONEY_FORMAT = "#,##0.00";
export const DATE_FORMAT = "yyyy\\-mm\\-dd;@";

export type ExportVariant = "input" | "ecriture" | "both";
export const EXPORT_VARIANTS: { variant: ExportVariant; label: string; suffix: string }[] = [
  { variant: "input", label: "Saisies", suffix: "_saisies" },
  { variant: "ecriture", label: "Écriture comptable", suffix: "_ecritures" },
  { variant: "both", label: "Les deux feuilles", suffix: "" },
];

export class CutoffExportError extends Error {}

// biome-ignore lint/suspicious/noControlCharactersInRegex: caractères interdits dans le XML des classeurs.
const ILLEGAL_TEXT = /[\x00-\x08\x0b-\x0c\x0e-\x1f]/;

export type OutValue = string | number | Date | null;

export function excelDate(value: unknown): Date | null {
  let iso: IsoDate | null = null;
  if (typeof value === "string" && isIsoDate(value)) iso = value;
  else {
    try {
      iso = parseDate(value);
    } catch {
      iso = null;
    }
  }
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** Montant arrondi au centime → nombre Excel (affichage uniquement). */
export function excelMoney(value: unknown): number | null {
  try {
    const number = toDec(value);
    return number === null ? null : roundMoney(number).toNumber();
  } catch {
    return null;
  }
}

export function excelNumber(value: unknown): number | null {
  try {
    const number = toDec(value);
    return number === null ? null : number.toNumber();
  } catch {
    return null;
  }
}

export function excelText(value: unknown, header: string): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  if (text === "") return null;
  if (text.length > 32767 || ILLEGAL_TEXT.test(text)) {
    throw new CutoffExportError(`Texte incompatible avec Excel : ${header}`);
  }
  return text;
}

/** Valeur brute (texte, nombre ou date) restituée telle quelle. */
export function excelAuto(value: unknown, header: string): OutValue {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" || value instanceof Date) return value;
  return excelText(value, header);
}

export type StyleOptions = {
  widths?: Record<string, number> | readonly number[];
  defaultWidth?: (header: string) => number;
  numberFormat?: (header: string) => string | undefined;
  autoFilterLastRow?: number | null;
};

function widthOf(options: StyleOptions, header: string, index: number): number {
  const widths = options.widths;
  if (Array.isArray(widths)) {
    if (index < widths.length) return widths[index];
  } else if (widths && header in (widths as Record<string, number>)) {
    return (widths as Record<string, number>)[header];
  }
  return options.defaultWidth ? options.defaultWidth(header) : Math.max(14, Math.min(45, header.length + 4));
}

function columnLetter(n: number): string {
  let label = "";
  let rest = n;
  while (rest > 0) {
    const mod = (rest - 1) % 26;
    label = String.fromCharCode(65 + mod) + label;
    rest = Math.floor((rest - 1) / 26);
  }
  return label;
}

/** `_xxx_style_sheet` : en-tête, largeurs, formats, volets figés, filtre. */
export function styleSheet(
  sheet: ExcelJS.Worksheet,
  columns: readonly string[],
  options: StyleOptions,
): void {
  const lastRow = sheet.rowCount;
  columns.forEach((header, index) => {
    const number = index + 1;
    const headerCell = sheet.getCell(1, number);
    headerCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
    headerCell.font = { name: "Calibri", bold: true, color: { argb: HEADER_FONT } };
    headerCell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    sheet.getColumn(number).width = widthOf(options, header, index);
    const format = options.numberFormat?.(header);
    for (let row = 2; row <= lastRow; row++) {
      const body = sheet.getCell(row, number);
      body.alignment = { vertical: "top", wrapText: true };
      if (format) body.numFmt = format;
    }
  });
  sheet.views = [{ state: "frozen", xSplit: 0, ySplit: 1, topLeftCell: "A2", showGridLines: false }];
  const filterRow = options.autoFilterLastRow === undefined ? lastRow : options.autoFilterLastRow;
  if (filterRow !== null && columns.length) {
    sheet.autoFilter = `A1:${columnLetter(columns.length)}${Math.max(1, filterRow)}`;
  }
  sheet.getRow(1).height = 30;
}

export function fillRow(
  sheet: ExcelJS.Worksheet,
  rowNumber: number,
  columns: number,
  argb: string,
  bold = false,
) {
  for (let column = 1; column <= columns; column++) {
    const target = sheet.getCell(rowNumber, column);
    target.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
    if (bold) target.font = { name: "Calibri", bold: true, color: { argb: TOTAL_FONT } };
  }
}

/** Colonnes d'écriture exportées (sans « Ligne source »). */
export const JOURNAL_EXPORT_COLUMNS = [
  "Date",
  "Code journal",
  "Numéro de compte",
  "Libellé de pièce",
  "Libellé de ligne",
  "Débit",
  "Crédit",
  "Famille de catégories",
  "Catégorie",
] as const;

export function journalRowValues(line: JournalLine, header: (name: string) => string = (n) => n): OutValue[] {
  return [
    excelDate(line.date),
    excelText(line.journalCode, header("Code journal")),
    excelText(line.account, header("Numéro de compte")),
    excelText(line.pieceLabel, header("Libellé de pièce")),
    excelText(line.lineLabel, header("Libellé de ligne")),
    excelMoney(line.debit),
    excelMoney(line.credit),
    excelText(line.family, header("Famille de catégories")),
    excelText(line.category, header("Catégorie")),
  ];
}

/**
 * Feuille d'écriture : lignes, « TOTAL ECRITURE », « CONTROLE EQUILIBRE »,
 * fond jaune et contrepartie grise.
 */
export function writeJournalSheet(
  workbook: Workbook,
  name: string,
  lines: JournalLine[],
  balance: Balance,
  options: {
    columns?: readonly string[];
    widths: Record<string, number> | readonly number[];
    greyAccounts: Set<string>;
    totalFill: string;
    numberFormat: (header: string) => string | undefined;
    /** Ligne de fin du filtre automatique (défaut : dernière ligne). */
    filterOnDataOnly?: boolean;
    styleBeforeFill?: boolean;
  },
): ExcelJS.Worksheet {
  const columns = options.columns ?? JOURNAL_EXPORT_COLUMNS;
  const sheet = workbook.addWorksheet(name);
  sheet.addRow([...columns]);
  for (const line of lines) sheet.addRow(journalRowValues(line));
  const totalRow = sheet.rowCount + 1;
  const totals: OutValue[] = new Array(columns.length).fill(null);
  totals[0] = "TOTAL ECRITURE";
  totals[5] = Number(balance.totalDebit);
  totals[6] = Number(balance.totalCredit);
  sheet.addRow(totals);
  const control: OutValue[] = new Array(columns.length).fill(null);
  control[0] = "CONTROLE EQUILIBRE";
  control[5] = balance.balanced ? "Oui" : "Non";
  control[6] = Number(balance.difference);
  sheet.addRow(control);
  styleSheet(sheet, columns, {
    widths: options.widths,
    numberFormat: options.numberFormat,
    autoFilterLastRow: options.filterOnDataOnly ? lines.length + 1 : undefined,
  });
  for (let row = 2; row < totalRow; row++) {
    const account = cleanText(sheet.getCell(row, 3).value);
    fillRow(sheet, row, columns.length, options.greyAccounts.has(account) ? GREY_FILL : YELLOW_FILL);
  }
  for (const row of [totalRow, totalRow + 1]) fillRow(sheet, row, columns.length, options.totalFill, true);
  return sheet;
}

export function addReportSheet(
  workbook: Workbook,
  name: string,
  report: Record<string, unknown>,
  widths: Record<string, number>,
): ExcelJS.Worksheet {
  const sheet = workbook.addWorksheet(name);
  sheet.addRow(["Élément", "Valeur"]);
  for (const [key, value] of Object.entries(report)) {
    const rendered =
      value === null || value === undefined
        ? null
        : typeof value === "object"
          ? JSON.stringify(value)
          : typeof value === "number"
            ? value
            : String(value);
    sheet.addRow([
      excelText(key, "Élément"),
      typeof rendered === "number" ? rendered : excelText(rendered, "Valeur"),
    ]);
  }
  styleSheet(sheet, ["Élément", "Valeur"], { widths });
  return sheet;
}

export async function createWorkbook(): Promise<Workbook> {
  return newWorkbook();
}

export async function workbookBuffer(workbook: Workbook): Promise<ArrayBuffer> {
  return (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
}

export function exportFileName(code: string, month: string, variant: ExportVariant): string {
  const suffix = EXPORT_VARIANTS.find((item) => item.variant === variant)?.suffix ?? "";
  return `Opencell_${code}_${month}${suffix}.xlsx`;
}
