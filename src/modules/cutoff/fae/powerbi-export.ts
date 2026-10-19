import { lastDay } from "@/lib/core/dates";
import { newWorkbook, type Workbook } from "@/lib/excel/workbook";
import type { PowerBiAccrual } from "../accruals";
import {
  DATE_FORMAT,
  excelDate,
  excelMoney,
  MONEY_FORMAT,
  type OutValue,
  styleSheet,
} from "../core/excel-export";

/**
 * Classeur « Accruals » : les deux feuilles du gabarit Accruals.xlsx.
 * - « Accruals - Pennylane » : lignes FAE du grand livre à la clôture ;
 * - « Accruals - Powerbi » : mêmes lignes au format de Fact_Revenue, avec date de facturation et
 *   date de paiement prévue. Rien n'est inventé : Deal status et Sales status, saisis à la main dans
 *   le gabarit, restent vides.
 */

const PENNYLANE_COLUMNS = [
  "Code",
  "End customer",
  "Revenue category",
  "Type",
  "Period start",
  "Period end",
  "Billable customer",
  "InvoiceID",
  "VAT",
  "Base Amount",
  "Amount VAT",
  "Amount Inc VAT",
  "TransType",
  "Date accrued",
  "paid",
] as const;

const POWERBI_COLUMNS = [
  "End customer",
  "Billable customer",
  "Short code",
  "Long code",
  "Project",
  "TransType",
  "Invoice ID",
  "VAT rate",
  "Invoice Line ID",
  "Source",
  "Revenue category",
  "Revenue sub-category",
  "Invoice date",
  "Accrual date",
  "Period start date",
  "Period end date",
  "Payment terms",
  "Due date",
  "Payment status",
  "Date paid",
  "Date payment expected",
  "Bad debt status",
  "Bad debt transfer date",
  "Currency",
  "Base Amount Ex VAT",
  "Amount Inc VAT",
  "Amount VAT",
  "Deal status",
  "Sales status",
] as const;

const DATE_COLUMNS = new Set([
  "Period start",
  "Period end",
  "Date accrued",
  "Invoice date",
  "Accrual date",
  "Period start date",
  "Period end date",
  "Due date",
  "Date paid",
  "Date payment expected",
  "Bad debt transfer date",
]);
const MONEY_COLUMNS = new Set(["Base Amount", "Amount VAT", "Amount Inc VAT", "Base Amount Ex VAT"]);

const rate = (value: string | null) => (value === null ? null : Number(value));
const numberFormat = (header: string) =>
  DATE_COLUMNS.has(header)
    ? DATE_FORMAT
    : MONEY_COLUMNS.has(header)
      ? MONEY_FORMAT
      : header === "VAT" || header === "VAT rate"
        ? "0.0%"
        : undefined;

export async function buildAccrualsWorkbook(input: {
  month: string;
  accruals: PowerBiAccrual[];
}): Promise<Workbook> {
  const closing = excelDate(lastDay(input.month));
  const workbook = await newWorkbook();

  const pennylane = workbook.addWorksheet("Accruals - Pennylane");
  pennylane.addRow([...PENNYLANE_COLUMNS]);
  for (const a of input.accruals) {
    const row: OutValue[] = [
      a.longCode,
      a.endCustomer,
      a.revenueCategory,
      a.label,
      excelDate(a.periodStartDate),
      excelDate(a.periodEndDate),
      a.billableCustomer,
      "N/A",
      rate(a.vatRate),
      excelMoney(a.baseAmountExVat),
      excelMoney(a.amountVat),
      excelMoney(a.amountIncVat),
      "Accrual",
      closing,
      "FALSE",
    ];
    pennylane.addRow(row);
  }
  styleSheet(pennylane, PENNYLANE_COLUMNS, { numberFormat });

  const powerbi = workbook.addWorksheet("Accruals - Powerbi");
  powerbi.addRow([...POWERBI_COLUMNS]);
  for (const a of input.accruals) {
    const row: OutValue[] = [
      a.endCustomer,
      a.billableCustomer,
      a.shortCode,
      a.longCode,
      a.project,
      "Accrual",
      "NA",
      rate(a.vatRate),
      "NA",
      "Pennylane",
      a.revenueCategory,
      a.revenueSubCategory,
      excelDate(a.invoiceDate),
      closing,
      excelDate(a.periodStartDate),
      excelDate(a.periodEndDate),
      null,
      null,
      "Unpaid",
      null,
      excelDate(a.datePaymentExpected),
      "FALSE",
      null,
      "EUR",
      excelMoney(a.baseAmountExVat),
      excelMoney(a.amountIncVat),
      excelMoney(a.amountVat),
      null,
      null,
    ];
    powerbi.addRow(row);
  }
  styleSheet(powerbi, POWERBI_COLUMNS, { numberFormat });
  return workbook;
}
