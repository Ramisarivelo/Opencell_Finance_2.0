import type ExcelJS from "exceljs";
import type { Recap } from "@/lib/contracts/billing-source";
import { isIsoDate, parts } from "@/lib/core/dates";
import { D, toDecimal } from "@/lib/core/money";
import { newWorkbook, type Workbook } from "@/lib/excel/workbook";
import type { ForecastResult, GeneratedIssue } from "../engine/forecast/generate";
import { type ForecastRow, REVENUE_COLUMNS } from "../engine/forecast/types";
import { orderedScenarios } from "../engine/scenarios";

/**
 * Exports Excel de la Base de facturation, générés dans le navigateur (port des exports
 * Forecast de `export/excel.py`) : les 30 colonnes de Revenue.xlsx, une feuille
 * `Forecast<code>` par scénario, police Aptos Narrow, en-tête 202020 blanc gras, volets
 * figés en A2, filtre automatique, formats date / montant / TVA identiques.
 */

export const DATE_FORMAT = "yyyy\\-mm\\-dd;@";
export const MONEY_FORMAT = "#,##0.00";
export const RATE_FORMAT = "0%";
const FONT = "Aptos Narrow";
const WIDE: Record<string, number> = {
  "End customer": 24,
  "Billable customer": 26,
  "Long code": 22,
  Project: 32,
  "Revenue sub-category": 28,
  Note: 55,
};

export function sheetName(scenario: string): string {
  return `Forecast${scenario}`;
}

function columnWidth(header: string, type: string): number {
  return WIDE[header] ?? (type === "date" || type === "money" ? 18 : 16);
}

export function formatFor(type: string): string {
  if (type === "date") return DATE_FORMAT;
  if (type === "money") return MONEY_FORMAT;
  if (type === "rate") return RATE_FORMAT;
  return "General";
}

function excelValue(value: string | null, type: string): string | number | Date | null {
  if (value === null || value === "") return null;
  if (type === "date") {
    const { year, month, day } = parts(value);
    return new Date(Date.UTC(year, month - 1, day));
  }
  if (type === "money") return toDecimal(value)?.toDecimalPlaces(2, D.ROUND_HALF_UP).toNumber() ?? null;
  if (type === "rate") return toDecimal(value)?.toNumber() ?? null;
  return value;
}

function issue(code: string, message: string, context: Partial<GeneratedIssue> = {}): GeneratedIssue {
  return { code, message, severity: "ERROR", blocking: true, ...context };
}

/** Refuse un résultat incomplet ou des lignes publiables mal formées ou modifiées. */
export function validateForecastExport(forecast: ForecastResult): GeneratedIssue[] {
  const errors: GeneratedIssue[] = [];
  const meta = forecast.metadata;
  const ht = meta.publicationMode === "ht";
  const publishable = new Set(ht ? ["READY", "INCOMPLETE"] : ["READY"]);
  if (meta.inputValid !== true || meta.complete !== true) {
    errors.push(
      issue(
        "INCOMPLETE_FORECAST",
        "Forecast incomplet : résoudre les décisions bloquées/incomplètes avant l'export final.",
      ),
    );
  }
  if (forecast.errors.length) errors.push(issue("UPSTREAM_ERRORS", "Le générateur contient des erreurs."));
  const decisionIds = new Set(forecast.decisions.map((d) => d.decisionId));
  if (
    !forecast.decisions.every(
      (d) => publishable.has(d.status) || d.status === "NO_AMOUNT" || d.status === "NOT_DUE",
    )
  ) {
    errors.push(issue("UNRESOLVED_DECISIONS", "Des décisions restent non facturables ou bloquées."));
  }
  if (!forecast.codes.length) errors.push(issue("MISSING_COLUMNS", "Aucun scénario à exporter."));
  let total = 0;
  for (const scenario of forecast.codes) {
    const rows = forecast.forecasts[scenario] ?? [];
    total += rows.length;
    rows.forEach((row, index) => {
      try {
        validateRow(row, scenario, publishable, decisionIds, ht);
      } catch (error) {
        errors.push(issue("INVALID_ROW", (error as Error).message, { scenario, row: index + 2 }));
      }
    });
  }
  if (meta.generatedRows !== total) {
    errors.push(issue("COUNT_MISMATCH", "Nombre de lignes différent des métadonnées du générateur."));
  }
  return errors;
}

function validateRow(
  row: ForecastRow,
  scenario: string,
  publishable: Set<string>,
  decisionIds: Set<string>,
  ht: boolean,
) {
  if (row.scenario !== scenario || !publishable.has(row.status))
    throw new Error("Scénario ou statut incohérent");
  if (!decisionIds.has(row.decisionId)) throw new Error("Ligne sans décision correspondante");
  for (const [key, label] of [
    ["endCustomer", "End customer"],
    ["currency", "Currency"],
    ["salesStatus", "Sales status"],
    ["revenueCategory", "Revenue category"],
  ] as const) {
    if (!row[key]?.trim()) throw new Error(`Champ obligatoire vide : ${label}`);
  }
  if (!row.sourceRefs.length) throw new Error("Références source absentes");
  const start = row.periodStartDate;
  if (!start || !isIsoDate(start)) throw new Error("Date absente ou non typée");
  if (row.invoiceDate !== start || row.accrualDate !== start || row.invoiceId !== start) {
    throw new Error("Invoice date, Accrual date et Invoice ID doivent égaler Period start date");
  }
  if (!row.periodEndDate || !isIsoDate(row.periodEndDate) || row.periodEndDate < start) {
    throw new Error("Fin de période antérieure au début");
  }
  if (row.datePaymentExpected !== null && row.datePaymentExpected < start) {
    throw new Error("Date de paiement prévue antérieure à la facture");
  }
  const base = toDecimal(row.baseAmountExVat);
  if (base === null) throw new Error("Montant non numérique");
  if (!base.eq(base.toDecimalPlaces(2))) throw new Error("Montant HT non arrondi au centime");
  const rate = toDecimal(row.vatRate);
  const vat = toDecimal(row.amountVat);
  const inc = toDecimal(row.amountIncVat);
  if (rate === null && (vat !== null || inc !== null)) throw new Error("TVA ou TTC sans taux de TVA");
  if (!ht && rate === null) throw new Error("Taux de TVA absent");
  if (
    rate !== null &&
    (rate.lt(0) ||
      rate.gt(1) ||
      vat === null ||
      inc === null ||
      !vat.eq(base.times(rate).toDecimalPlaces(2, D.ROUND_HALF_UP)) ||
      !inc.eq(base.plus(vat)))
  ) {
    throw new Error("HT/TVA/TTC incohérents");
  }
}

function styleHeader(cell: ExcelJS.Cell) {
  cell.font = { name: FONT, size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF202020" } };
  cell.border = { bottom: { style: "thin", color: { argb: "FFD9D9D9" } } };
  cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
}

/** Écrit une feuille Forecast<code> au format Revenue.xlsx. */
function writeForecastSheet(workbook: Workbook, scenario: string, rows: ForecastRow[]) {
  const sheet = workbook.addWorksheet(sheetName(scenario), {
    views: [{ state: "frozen", xSplit: 0, ySplit: 1, topLeftCell: "A2", showGridLines: false }],
    pageSetup: { fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:1" },
  });
  sheet.columns = REVENUE_COLUMNS.map((column) => ({ width: columnWidth(column.header, column.type) }));
  const header = sheet.addRow(REVENUE_COLUMNS.map((column) => column.header));
  header.eachCell((cell) => styleHeader(cell));
  for (const row of rows) {
    const line = sheet.addRow(REVENUE_COLUMNS.map((column) => excelValue(row[column.key], column.type)));
    line.height = 15;
    REVENUE_COLUMNS.forEach((column, index) => {
      const cell = line.getCell(index + 1);
      cell.font = { name: FONT, size: 11, color: { argb: "FF202020" } };
      cell.alignment = { vertical: "middle" };
      cell.numFmt = formatFor(column.type);
    });
  }
  sheet.autoFilter = `A1:AD${rows.length + 1}`;
}

/** Classeur des scénarios donnés (ordre BC, MC, WC puis les autres). */
export async function buildForecastWorkbook(
  rowsByScenario: Record<string, ForecastRow[]>,
): Promise<Workbook> {
  const workbook = await newWorkbook();
  for (const scenario of orderedScenarios(Object.keys(rowsByScenario))) {
    writeForecastSheet(workbook, scenario, rowsByScenario[scenario]);
  }
  return workbook;
}

/** Export complet validé : refusé tant que le Forecast n'est pas complet. */
export async function exportForecast(
  forecast: ForecastResult,
  scenarios?: string[],
): Promise<{ workbook: Workbook | null; errors: GeneratedIssue[]; empty: boolean }> {
  const errors = validateForecastExport(forecast);
  if (errors.length) return { workbook: null, errors, empty: false };
  const selected = (scenarios ?? forecast.codes).map((code) => code.toUpperCase());
  for (const code of selected) {
    if (!forecast.codes.includes(code)) throw new Error("Scénario inconnu");
  }
  const rows = Object.fromEntries(selected.map((code) => [code, forecast.forecasts[code] ?? []]));
  const empty = Object.values(rows).every((list) => !list.length);
  return { workbook: await buildForecastWorkbook(rows), errors: [], empty };
}

// --------------------------------------------------------------------------- Recap

export const RECAP_METRIC_ORDER = [
  "Net MRR",
  "Carry-over",
  "Churn",
  "Downsell",
  "Upsell",
  "New",
  "Revenue",
  "Licensing",
  "Professional services",
  "Software",
  "Services",
];
export const RECAP_PERIOD_LABELS: Record<string, string> = {
  ytd: "Mois de clôture (YTD)",
  fy26: "Fin 2026",
  fy27: "Fin 2027",
};
const RECAP_PERIOD_ORDER = ["ytd", "fy26", "fy27"];

export type RecapFrame = { columns: string[]; rows: (string | number | null)[][] };

/** Tableaux du Recap / Summary : une table par scénario, mesures dans l'ordre audité (k€). */
export function recapFrames(recap: Recap | null | undefined): Record<string, RecapFrame> {
  const frames: Record<string, RecapFrame> = {};
  if (!recap?.scenarios) return frames;
  for (const [code, section] of Object.entries(recap.scenarios)) {
    const periods = [
      ...RECAP_PERIOD_ORDER.filter((p) => p in (section.periods ?? {})),
      ...Object.keys(section.periods ?? {})
        .filter((p) => !RECAP_PERIOD_ORDER.includes(p))
        .sort(),
    ];
    const rows: (string | number | null)[][] = [];
    for (const metric of RECAP_METRIC_ORDER) {
      const values = section.metrics?.[metric];
      if (!values) continue;
      rows.push([metric, ...periods.map((p) => values[p] ?? null)]);
    }
    if (rows.length) {
      frames[code] = {
        columns: ["Mesure", ...periods.map((p) => RECAP_PERIOD_LABELS[p] ?? section.periods[p]?.label ?? p)],
        rows,
      };
    }
  }
  return frames;
}

/** Classeur Recap : une feuille `Recap<code>` par scénario retenu. */
export async function buildRecapWorkbook(
  frames: Record<string, RecapFrame>,
  scenarios?: string[],
): Promise<Workbook> {
  const allowed = new Set((scenarios ?? Object.keys(frames)).map((s) => s.toUpperCase()));
  const selected = Object.entries(frames).filter(([code]) => allowed.has(code));
  if (!selected.length) throw new Error("Aucune donnée Recap disponible.");
  const workbook = await newWorkbook();
  for (const [code, frame] of selected) {
    const sheet = workbook.addWorksheet(`Recap${code}`, {
      views: [{ state: "frozen", xSplit: 0, ySplit: 1, topLeftCell: "A2" }],
    });
    sheet.columns = frame.columns.map(() => ({ width: 24 }));
    const header = sheet.addRow(frame.columns);
    header.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FF1E2D4B" } };
    });
    for (const row of frame.rows) sheet.addRow(row);
  }
  return workbook;
}
