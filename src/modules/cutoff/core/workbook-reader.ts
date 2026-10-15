import { isCellError, isFormula, loadExcelJs, normalizeValue } from "@/lib/excel/workbook";
import { type CellRaw, DetectionError, type SheetData, type WorkbookData } from "./detection";

/**
 * Lecture d'un fichier de saisie de cut-off DANS LE NAVIGATEUR (port de
 * `detection.read_workbook`) : .xlsx/.xlsm via exceljs (valeurs en cache,
 * formules, lignes et feuilles masquées), CSV « ; », « , » ou tabulation en
 * UTF-8 (BOM accepté) ou Windows-1252. Aucune formule ni macro n'est exécutée.
 */

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

function extension(name: string): string {
  const match = /\.[^.]+$/.exec(name.toLowerCase());
  return match ? match[0] : "";
}

function decode(content: ArrayBuffer): string {
  const bytes = new Uint8Array(content);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Découpe un CSV (guillemets doublés, champs multilignes) avec le séparateur donné. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Choisit le séparateur le plus régulier parmi « ; », « , » et tabulation. */
export function sniffDelimiter(text: string): string {
  const sample = text.slice(0, 4096);
  const lines = sample
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .slice(0, 20);
  let best = sample.includes(";") ? ";" : ",";
  let bestScore = -1;
  for (const delimiter of [";", ",", "\t"]) {
    const counts = lines.map((line) => parseCsv(line, delimiter)[0]?.length ?? 0);
    const multi = counts.filter((count) => count > 1);
    if (!multi.length) continue;
    const mode = [...multi].sort(
      (a, b) => multi.filter((c) => c === b).length - multi.filter((c) => c === a).length,
    )[0];
    const score = multi.filter((count) => count === mode).length * 100 + mode;
    if (score > bestScore) {
      bestScore = score;
      best = delimiter;
    }
  }
  return best;
}

export function readCsvText(text: string, name: string): WorkbookData {
  const rows = parseCsv(text, sniffDelimiter(text));
  if (!rows.length) throw new DetectionError("Le fichier CSV est vide.");
  return {
    sheets: [{ name: "CSV", values: rows, formulas: {}, hiddenRows: [], hidden: false }],
    sourceName: name,
  };
}

function cellRaw(value: ReturnType<typeof normalizeValue>): CellRaw {
  if (value === null) return null;
  if (isCellError(value)) return value.error;
  return value as CellRaw;
}

export async function readXlsx(content: ArrayBuffer, name: string): Promise<WorkbookData> {
  const ExcelJs = await loadExcelJs();
  const workbook = new ExcelJs.Workbook();
  try {
    await workbook.xlsx.load(content);
  } catch (error) {
    throw new DetectionError(`Impossible de lire le fichier Excel ${name} : ${(error as Error).message}`);
  }
  const sheets: SheetData[] = [];
  for (const worksheet of workbook.worksheets) {
    const values: CellRaw[][] = [];
    const formulas: Record<string, string> = {};
    const hiddenRows: number[] = [];
    const rowCount = worksheet.rowCount;
    const columnCount = worksheet.columnCount;
    for (let r = 1; r <= rowCount; r++) {
      const row = worksheet.getRow(r);
      if (row.hidden) hiddenRows.push(r);
      const line: CellRaw[] = [];
      for (let c = 1; c <= columnCount; c++) {
        const excelCell = row.getCell(c);
        line.push(cellRaw(normalizeValue(excelCell.value)));
        if (isFormula(excelCell)) formulas[`${r}:${c}`] = `=${excelCell.formula ?? ""}`;
      }
      values.push(line);
    }
    sheets.push({
      name: worksheet.name,
      values,
      formulas,
      hiddenRows,
      hidden: worksheet.state !== "visible",
    });
  }
  if (!sheets.length) throw new DetectionError(`Le classeur ${name} ne contient aucune feuille.`);
  return { sheets, sourceName: name };
}

/** Lit un fichier téléversé (.xlsx, .xlsm ou .csv). */
export async function readUploadedWorkbook(
  content: ArrayBuffer,
  name: string,
  maxBytes = MAX_UPLOAD_BYTES,
): Promise<WorkbookData> {
  if (!content.byteLength) throw new DetectionError("Le fichier est vide.");
  if (content.byteLength > maxBytes) {
    throw new DetectionError(
      `Le fichier dépasse la taille maximale de ${Math.floor(maxBytes / 1024 / 1024)} Mo.`,
    );
  }
  const suffix = extension(name);
  if (suffix === ".xlsx" || suffix === ".xlsm") return readXlsx(content, name);
  if (suffix === ".csv") return readCsvText(decode(content), name);
  if (suffix === ".xls") {
    throw new DetectionError("La lecture .xls n'est pas disponible ; convertissez le fichier en .xlsx.");
  }
  throw new DetectionError("Format non pris en charge : utilisez un fichier .xlsx, .xlsm ou .csv.");
}
