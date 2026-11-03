import { todayParis } from "@/lib/core/dates";
import {
  cellValue,
  downloadWorkbook,
  isCellError,
  newWorkbook,
  readWorkbook,
  type Worksheet,
} from "@/lib/excel/workbook";
import { DIMENSION_SHEET_NAMES, isDimensionWorkbook, type Sheets } from "../core/dimension";
import { referentialToRows } from "../core/excel";

/**
 * Lecture et écriture des classeurs de la base clients, DANS LE NAVIGATEUR : Vercel limite les requêtes à
 * 4,5 Mo, le serveur ne reçoit que des données structurées.
 */

type Cell = string | number | boolean | Date | null;

/** Cellules d'une feuille : valeur affichée (résultat en cache d'une formule), les erreurs deviennent vides. */
function rowsOf(sheet: Worksheet): Cell[][] {
  const out: Cell[][] = [];
  for (let r = 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const cells: Cell[] = [];
    for (let c = 1; c <= sheet.columnCount; c++) {
      const value = cellValue(row.getCell(c));
      cells.push(isCellError(value) ? null : value);
    }
    out.push(cells);
  }
  return out;
}

/**
 * Classeur « référentiel clients et projets » : seules les feuilles de dimensions sont converties en
 * cellules (l'historique de plusieurs centaines de milliers de lignes n'est pas lu). `null` si le classeur
 * n'a aucune des feuilles attendues.
 */
export async function readDimensionWorkbook(
  file: File,
): Promise<{ sheets: Sheets; sheetNames: string[] } | null> {
  const workbook = await readWorkbook(file);
  const sheetNames = workbook.worksheets.map((sheet) => sheet.name);
  if (!isDimensionWorkbook(sheetNames)) return null;
  const wanted = new Set(DIMENSION_SHEET_NAMES.map((name) => name.toLowerCase()));
  const sheets: Sheets = {};
  for (const sheet of workbook.worksheets) {
    if (wanted.has(sheet.name.trim().toLowerCase())) sheets[sheet.name] = rowsOf(sheet);
  }
  return { sheets, sheetNames };
}

/** Classeur « à plat » (modèle ou export de la base) : première feuille. */
export async function readFlatWorkbook(file: File): Promise<{ rows: Cell[][]; sheetName: string | null }> {
  const workbook = await readWorkbook(file);
  const first = workbook.worksheets[0];
  return { rows: first ? rowsOf(first) : [], sheetName: first?.name ?? null };
}

type OutRow = (string | number | null)[][];

async function download(rows: OutRow, sheetName: string, fileName: string) {
  const workbook = await newWorkbook();
  const sheet = workbook.addWorksheet(sheetName);
  for (const row of rows) sheet.addRow(row);
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  // Largeur d'après les 300 premières lignes, bornée pour rester lisible.
  const widths: number[] = [];
  for (const row of rows.slice(0, 300))
    row.forEach((value, index) => {
      widths[index] = Math.max(widths[index] ?? 0, String(value ?? "").length);
    });
  sheet.columns.forEach((column, index) => {
    column.width = Math.min(40, Math.max(14, (widths[index] ?? 0) + 2));
  });
  await downloadWorkbook(workbook, fileName);
}

/** Exporte toute la base : une ligne par ligne de facturation, relisible par l'import. */
export async function exportClientsWorkbook(rows: OutRow, sheetName: string) {
  await download(rows, sheetName, `Base clients ${todayParis()}.xlsx`);
}

/** Modèle d'import : les en-têtes reconnus, sans donnée. */
export async function downloadClientsTemplate(sheetName: string) {
  await download(
    referentialToRows({ ends: [], billables: [], lines: [] }, [], { onlyHeader: true }),
    sheetName,
    "Modele base clients.xlsx",
  );
}
