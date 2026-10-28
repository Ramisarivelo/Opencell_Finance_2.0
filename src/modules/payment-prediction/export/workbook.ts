/** ExcelJS report: no formulas, hyperlinks, paid date or inferred values. */
import { newWorkbook } from "@/lib/excel/workbook";
import type { CollectedReport } from "../review";
import type { ReviewState } from "../review-contracts";
export function safeText(value: string | null): string | null {
  return value !== null && /^[\s\uFEFF]*[=+\-@]/.test(value) ? `'${value}` : value;
}
const date = (v: string | null) => (v === null ? null : new Date(`${v}T00:00:00.000Z`));
const money = (v: string | null) =>
  v === null ? null : Math.abs(Number(v)) < 1e12 ? Number(v) : safeText(v);
export async function buildPredictionWorkbook(
  report: CollectedReport,
  review: ReviewState,
  trace: Record<string, unknown>,
) {
  const wb = await newWorkbook();
  wb.title = "Forecast — BROUILLON NON PUBLIE";
  const headers = [
    "Event ID",
    "Client ID",
    "Client",
    "Projet",
    "Code projet",
    "Scénario",
    "Invoice ID",
    "Date facture prévisionnelle",
    "Échéance source",
    "Date attendue source",
    "Date paiement estimée",
    "Délai estimé (jours)",
    "Méthode",
    "Statut",
    "Raisons",
    "Paiements historiques",
    "Montant HT",
    "Devise",
    "Confiance : type",
    "Confiance : valeur",
    "Confiance calibrée",
    "Intervalle début",
    "Intervalle fin",
    "Niveau intervalle",
    "End customer",
    "Billable customer",
    "Short code",
    "Long code",
    "Project",
    "TransType",
    "Invoice ID source",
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
    "Note",
  ];
  for (const [name, rows] of [
    ["Résultats", report.rows],
    ["Exceptions", report.rows.filter((r) => r.status !== "ESTIMATED")],
  ] as const) {
    const sheet = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.addRow(headers);
    for (const r of rows) {
      const values = [
        r.eventId,
        r.clientId,
        r.customer,
        r.project,
        r.longCode,
        r.scenario,
        r.invoiceId,
        date(r.invoiceDate),
        date(r.dueDate),
        date(r.sourceExpectedPaymentDate),
        date(r.predictedDatePaymentExpected),
        r.predictedDelayDays,
        r.method,
        r.status,
        r.reasonCodes.join(" | "),
        r.historyInvoiceCount,
        money(r.baseAmountExVat),
        r.currency,
        r.confidence?.kind ?? null,
        r.confidence?.value ?? null,
        r.confidence?.calibrated ?? null,
        date(r.interval?.lower ?? null),
        date(r.interval?.upper ?? null),
        r.interval?.level ?? null,
        null,
        r.customer,
        r.shortCode,
        r.longCode,
        r.project,
        "Forecast",
        r.invoiceId,
        null,
        r.invoiceLineId ?? null,
        "Forecast",
        r.revenueCategory,
        r.revenueSubCategory,
        date(r.invoiceDate),
        null,
        date(r.periodStartDate),
        date(r.periodEndDate),
        r.paymentTerms,
        date(r.dueDate),
        "Unpaid",
        null,
        date(r.predictedDatePaymentExpected),
        null,
        null,
        r.currency,
        money(r.baseAmountExVat),
        null,
        null,
        null,
        null,
        null,
      ];
      sheet.addRow(values.map((v) => (typeof v === "string" ? safeText(v) : v)));
    }
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, sheet.rowCount), column: headers.length },
    };
    sheet.columns.forEach((column, i) => {
      column.width = [2, 3, 14].includes(i) ? 45 : i === 0 ? 38 : 24;
    });
    for (let n = 2; n <= sheet.rowCount; n++) {
      for (const col of [8, 9, 10, 11, 22, 23, 37, 39, 40, 42, 44, 46])
        sheet.getCell(n, col).numFmt = "dd/mm/yyyy";
      sheet.getCell(n, 17).numFmt = "#,##0.00";
    }
  }
  const traceSheet = wb.addWorksheet("Traçabilité");
  traceSheet.columns = [
    { header: "Champ", width: 38 },
    { header: "Valeur", width: 100 },
  ];
  const p = report.page;
  const entries = {
    warning:
      "BROUILLON — NON PUBLIE. La revue humaine n'approuve ni le moteur ni la publication. Date paid absente.",
    jobId: p.jobId,
    runId: p.runId,
    closingDate: p.closingDate,
    modelVersion: p.modelVersion,
    rulesVersion: p.rulesVersion,
    featureVersion: p.featureVersion,
    publicationAuthorized: false,
    reviewStatus: review.status,
    review: review.latest,
    filters: p.filters,
    exportedRows: report.rows.length,
    totalFrozenRows: p.summary.totalRows,
    distinctFilteredEvents: p.summary.events,
    amountsByScenarioCurrency: p.summary.amounts,
    moneyNote:
      "Montants >= 1 000 000 000 000 conservés comme texte exact. Scénarios et devises non additionnés.",
    ...trace,
  };
  for (const [key, value] of Object.entries(entries))
    traceSheet.addRow([safeText(key), safeText(typeof value === "string" ? value : JSON.stringify(value))]);
  for (const sheet of wb.worksheets) {
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF14201D" } };
    sheet.getRow(1).height = 30;
    sheet.eachRow((row) =>
      row.eachCell((cell) => {
        cell.alignment = { vertical: "top", wrapText: true };
      }),
    );
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
