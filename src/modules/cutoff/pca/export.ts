import type { Workbook } from "@/lib/excel/workbook";
import {
  addReportSheet,
  CutoffExportError,
  createWorkbook,
  DATE_FORMAT,
  type ExportVariant,
  excelAuto,
  excelDate,
  excelMoney,
  excelNumber,
  fillRow,
  MONEY_FORMAT,
  type OutValue,
  styleSheet,
  TOTAL_FILL_ROSE,
  writeJournalSheet,
} from "../core/excel-export";
import { checkBalance } from "../core/journal";
import type { CustomColumn, JournalResult, Row } from "../core/types";
import { computePcaTotals } from "./calc";
import { ACCOUNT_PCA, PCA_ALL_COLUMNS, PCA_COLUMNS } from "./schema";

/** Export PCA (`export_pca` de `export/excel.py`) : PCA_Input, PCA_Ecriture, PCA_Import_Rapport. */

const PERCENT_COLUMNS = new Set(["Prorata"]);
const MONEY_COLUMNS = new Set(["Montant HT", "CA P/L", "PCA bilan", "Débit", "Crédit"]);
const DATE_COLUMNS = new Set(["Date", "Date début", "Date fin"]);
const INPUT_WIDTHS: Record<string, number> = {
  Client: 23,
  "N° facture": 20,
  "Montant HT": 16,
  "Code analytique": 21,
  "Date début": 14,
  "Date fin": 14,
  Jours: 10,
  Prorata: 12,
  "CA P/L": 16,
  "PCA bilan": 16,
  Compte: 13,
  Source: 42,
  "Ligne fichier": 13,
};
const JOURNAL_WIDTHS: Record<string, number> = {
  Date: 14,
  "Code journal": 14,
  "Numéro de compte": 18,
  "Libellé de pièce": 18,
  "Libellé de ligne": 72,
  Débit: 16,
  Crédit: 16,
  "Famille de catégories": 25,
  Catégorie: 24,
};

function numberFormat(header: string): string | undefined {
  if (MONEY_COLUMNS.has(header)) return MONEY_FORMAT;
  if (PERCENT_COLUMNS.has(header)) return "0.00%";
  if (DATE_COLUMNS.has(header)) return DATE_FORMAT;
  return undefined;
}

function value(raw: unknown, header: string, custom: Map<string, CustomColumn>): OutValue {
  if (raw === null || raw === undefined || raw === "") return null;
  if (DATE_COLUMNS.has(header) || custom.get(header)?.kind === "date") return excelDate(raw);
  if (MONEY_COLUMNS.has(header) || custom.get(header)?.kind === "nombre") return excelMoney(raw);
  if (PERCENT_COLUMNS.has(header) || header === "Jours" || header === "Ligne fichier")
    return excelNumber(raw);
  return excelAuto(raw, header);
}

/** Colonnes de PCA_Input : standard, personnalisées, puis Source / Ligne fichier. */
export function pcaInputColumns(customColumns: CustomColumn[]): string[] {
  const standard = new Set<string>(PCA_ALL_COLUMNS);
  return [
    ...PCA_COLUMNS,
    ...customColumns.map((column) => column.name).filter((name) => !standard.has(name)),
    "Source",
    "Ligne fichier",
  ];
}

export async function exportPca(input: {
  computed: Row[];
  journal: JournalResult;
  variant: ExportVariant;
  customColumns: CustomColumn[];
  report?: Record<string, unknown> | null;
}): Promise<Workbook> {
  const { computed, journal, variant } = input;
  if (journal.hasBlocking || !journal.exportAllowed) {
    throw new CutoffExportError("Export PCA interdit : des erreurs bloquantes doivent être corrigées.");
  }
  const balance = checkBalance(journal.lines);
  if (variant !== "input" && !balance.balanced) {
    throw new CutoffExportError(
      "Export de l'écriture PCA interdit : débit et crédit ne sont pas équilibrés.",
    );
  }
  const workbook = await createWorkbook();
  const custom = new Map(input.customColumns.map((column) => [column.name, column]));
  if (variant === "input" || variant === "both") {
    const columns = pcaInputColumns(input.customColumns);
    const sheet = workbook.addWorksheet("PCA_Input");
    sheet.addRow(columns);
    for (const row of computed) sheet.addRow(columns.map((header) => value(row[header], header, custom)));
    const totals = computePcaTotals(computed);
    const totalValues: OutValue[] = new Array(columns.length).fill(null);
    totalValues[0] = "TOTAL PCA";
    totalValues[columns.indexOf("Montant HT")] = Number(totals.totalHt);
    totalValues[columns.indexOf("CA P/L")] = Number(totals.totalCa);
    totalValues[columns.indexOf("PCA bilan")] = Number(totals.totalPca);
    sheet.addRow(totalValues);
    fillRow(sheet, sheet.rowCount, columns.length, TOTAL_FILL_ROSE, true);
    styleSheet(sheet, columns, {
      widths: INPUT_WIDTHS,
      numberFormat: (header) =>
        numberFormat(header) ?? (custom.get(header)?.kind === "date" ? DATE_FORMAT : undefined),
    });
  }
  if (variant === "ecriture" || variant === "both") {
    writeJournalSheet(workbook, "PCA_Ecriture", journal.lines, balance, {
      widths: JOURNAL_WIDTHS,
      greyAccounts: new Set([ACCOUNT_PCA]),
      totalFill: TOTAL_FILL_ROSE,
      numberFormat,
    });
  }
  if (variant === "both" && input.report) {
    addReportSheet(workbook, "PCA_Import_Rapport", input.report, { Élément: 25, Valeur: 100 });
  }
  return workbook;
}
