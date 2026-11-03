import { cellValue, downloadWorkbook, isCellError, newWorkbook, readWorkbook } from "@/lib/excel/workbook";
import type { Sheets } from "../core/dimension";
import { isDimensionWorkbook } from "../core/dimension";
import { customersToRows } from "../core/excel";
import type { Customer } from "../core/types";

/** Feuilles du classeur « référentiel clients et projets » : seules celles-ci sont lues. */
const DIMENSION_SHEETS = ["dim_customer", "dim_customer_full", "prospects", "billable_customer"];

type Cell = string | number | boolean | Date | null;

export type ReadResult =
  | { format: "dimension"; sheets: Sheets; sheetNames: string[] }
  | { format: "table"; rows: Cell[][]; sheetNames: string[] };

/** Lit le classeur dans le navigateur : le serveur ne reçoit que les données structurées. */
export async function readCustomerWorkbook(file: File): Promise<ReadResult> {
  const workbook = await readWorkbook(file);
  const sheetNames = workbook.worksheets.map((ws) => ws.name);
  const rowsOf = (ws: (typeof workbook.worksheets)[number]): Cell[][] => {
    const out: Cell[][] = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: Cell[] = [];
      for (let c = 1; c <= ws.columnCount; c++) {
        const value = cellValue(row.getCell(c));
        cells.push(isCellError(value) ? null : value);
      }
      out.push(cells);
    }
    return out;
  };
  if (isDimensionWorkbook(sheetNames)) {
    const sheets: Sheets = {};
    for (const ws of workbook.worksheets) {
      if (DIMENSION_SHEETS.includes(ws.name.trim().toLowerCase())) sheets[ws.name] = rowsOf(ws);
    }
    return { format: "dimension", sheets, sheetNames };
  }
  const first = workbook.worksheets[0];
  return { format: "table", rows: first ? rowsOf(first) : [], sheetNames };
}

async function download(rows: (string | number | null)[][], sheetName: string, fileName: string) {
  const workbook = await newWorkbook();
  const sheet = workbook.addWorksheet(sheetName);
  for (const row of rows) sheet.addRow(row);
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.columns.forEach((column) => {
    column.width = 20;
  });
  await downloadWorkbook(workbook, fileName);
}

/** Exporte toute la base (une ligne par ligne de facturation, relisible par l'import). */
export async function exportCustomersWorkbook(customers: Customer[], sheetName: string) {
  const today = new Date().toISOString().slice(0, 10);
  await download(customersToRows(customers), sheetName, `Base clients ${today}.xlsx`);
}

/** Modèle d'import : en-têtes et deux lignes d'exemple. */
export async function downloadCustomerTemplate(sheetName: string) {
  const example = (
    over: Partial<Parameters<typeof customersToRows>[0][number]> & {
      lines?: Parameters<typeof customersToRows>[0][number]["lines"];
    },
  ) => ({
    name: "Exemple SAS",
    billableCustomerName: null,
    status: "active",
    country: "FR",
    shortCode: "EXE",
    groupName: null,
    currency: "EUR",
    vatRate: "0.2",
    vatRegime: "standard",
    paymentDelayDays: 30,
    pennylaneCustomerId: null,
    aliases: [{ alias: "EXEMPLE" }],
    notes: null,
    lines: [],
    ...over,
  });
  const rows = customersToRows([
    example({
      lines: [
        {
          kind: "mrr",
          projectCode: "EXE-FR-001",
          projectName: "Plateforme",
          product: "Licence",
          frequency: "Quarterly",
          vatRate: null,
          firstBillingDate: "2026-01-15",
          revenueCategory: "Licensing",
          dealStatus: null,
          status: "active",
          notes: null,
        },
      ],
    }),
  ]);
  await download(rows, sheetName, "Modele base clients.xlsx");
}
