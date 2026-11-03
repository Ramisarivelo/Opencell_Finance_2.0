import { safeCellText } from "@/lib/core/text";
import { newWorkbook } from "@/lib/excel/workbook";
import type { PaymentDelayMethod } from "../calculation";
import type { ClientEstimateRow } from "../client-report";

export type ClientReportWorkbookLabels = {
  sheetName: string;
  empty: string;
  columns: {
    client: string;
    category: string;
    delay: string;
    lower: string;
    upper: string;
    method: string;
    payments: string;
    reason: string;
  };
  methods: Record<PaymentDelayMethod, string>;
};

export async function buildClientReportWorkbook(
  rows: readonly ClientEstimateRow[],
  labels: ClientReportWorkbookLabels,
) {
  const workbook = await newWorkbook();
  workbook.title = labels.sheetName;
  const sheet = workbook.addWorksheet(labels.sheetName, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.addRow([
    labels.columns.client,
    labels.columns.category,
    labels.columns.delay,
    labels.columns.lower,
    labels.columns.upper,
    labels.columns.method,
    labels.columns.payments,
    labels.columns.reason,
  ]);
  for (const row of rows) {
    sheet.addRow([
      safeCellText(row.clientLabel),
      safeCellText(row.category ?? labels.empty),
      row.delayDays,
      row.lowerDays,
      row.upperDays,
      safeCellText(labels.methods[row.method]),
      row.paymentCount,
      safeCellText(row.reason ?? labels.empty),
    ]);
  }
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, sheet.rowCount), column: 8 },
  };
  sheet.columns = [
    { width: 34 },
    { width: 26 },
    { width: 15 },
    { width: 12 },
    { width: 12 },
    { width: 24 },
    { width: 16 },
    { width: 58 },
  ];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF14201D" } };
  sheet.getRow(1).height = 30;
  sheet.eachRow((row) =>
    row.eachCell((cell) => {
      cell.alignment = { vertical: "top", wrapText: true };
    }),
  );
  for (let row = 2; row <= sheet.rowCount; row++) {
    for (const column of [3, 4, 5]) sheet.getCell(row, column).numFmt = "0.0";
    sheet.getCell(row, 7).numFmt = "0";
  }
  return workbook;
}
