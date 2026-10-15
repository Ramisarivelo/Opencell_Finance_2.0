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
  writeJournalSheet,
  YELLOW_FILL,
} from "../core/excel-export";
import { checkBalance } from "../core/journal";
import { dateOrNull } from "../core/parsing";
import type { CustomColumn, JournalResult, Row } from "../core/types";
import { computeCcaTotals } from "./calc";
import { CCA_ACCOUNT, CCA_ALL_COLUMNS, CCA_COLUMNS } from "./schema";

/** Export CCA (`export_cca` de `export/excel.py`) : CCA_Input, CCA_Ecriture, CCA_Import_Rapport. */

const MONEY_COLUMNS = new Set(["Montant HT", "CCA", "Charge de l'exercice", "CCA forcé", "Débit", "Crédit"]);
const INTEGER_COLUMNS = new Set(["Jours période", "Jours restants", "Ligne fichier"]);
const DATE_COLUMNS = new Set(["Date début", "Date fin", "Date facture"]);
const INPUT_WIDTHS = [16, 30, 14, 14, 13, 15, 20, 14, 15, 12, 14, 20, 14, 42, 18, 14, 14];
const INPUT_WIDTH_BY_HEADER: Record<string, number> = Object.fromEntries(
  CCA_ALL_COLUMNS.map((header, index) => [header, INPUT_WIDTHS[index]]),
);
const JOURNAL_WIDTHS = [14, 14, 18, 17, 64, 16, 16, 25, 24];

export const CCA_TOTAL_LABEL = "TOTAL CHARGES CONSTATÉES D’AVANCE";

function numberFormat(header: string): string | undefined {
  if (MONEY_COLUMNS.has(header)) return MONEY_FORMAT;
  if (header === "Prorata") return "0.00%";
  if (DATE_COLUMNS.has(header) || header === "Date") return DATE_FORMAT;
  return undefined;
}

function value(raw: unknown, header: string, custom: Map<string, CustomColumn>): OutValue {
  if (raw === null || raw === undefined || raw === "") return null;
  if (MONEY_COLUMNS.has(header)) return excelMoney(raw);
  if (header === "Prorata") return excelNumber(raw);
  if (INTEGER_COLUMNS.has(header)) {
    const number = excelNumber(raw);
    return number === null ? excelAuto(raw, header) : Math.trunc(number);
  }
  // « Date facture » accepte le littéral FNP ; les vraies dates restent typées.
  if (DATE_COLUMNS.has(header)) {
    const iso = dateOrNull(raw);
    return iso === null ? excelAuto(raw, header) : excelDate(iso);
  }
  const kind = custom.get(header)?.kind;
  if (kind === "date") return excelDate(raw) ?? excelAuto(raw, header);
  if (kind === "nombre") return excelMoney(raw) ?? excelAuto(raw, header);
  return excelAuto(raw, header);
}

/** Colonnes de CCA_Input : saisie, personnalisées (après « Note »), puis Source / Ligne fichier / Statut. */
export function ccaInputColumns(customColumns: CustomColumn[]): string[] {
  const standard = new Set<string>(CCA_ALL_COLUMNS);
  return [
    ...CCA_COLUMNS,
    ...customColumns
      .map((column) => column.name)
      .filter((name) => !standard.has(name) && !name.startsWith("__")),
    "Source",
    "Ligne fichier",
    "Statut",
  ];
}

export async function exportCca(input: {
  computed: Row[];
  statuses: readonly string[];
  journal: JournalResult;
  variant: ExportVariant;
  customColumns?: CustomColumn[];
  report?: Record<string, unknown> | null;
}): Promise<Workbook> {
  const { computed, journal, variant, statuses } = input;
  const customColumns = input.customColumns ?? [];
  const balance = checkBalance(journal.lines);
  // Comme l'ancienne application, seules les variantes avec écriture sont gardées.
  if (variant !== "input") {
    if (journal.hasBlocking || !journal.exportAllowed) {
      throw new CutoffExportError("Export CCA interdit : des erreurs bloquantes doivent être corrigées.");
    }
    if (!balance.balanced) {
      throw new CutoffExportError(
        "Export de l'écriture CCA interdit : débit et crédit ne sont pas équilibrés.",
      );
    }
  }
  const workbook = await createWorkbook();
  const custom = new Map(customColumns.map((column) => [column.name, column]));
  if (variant === "input" || variant === "both") {
    const columns = ccaInputColumns(customColumns);
    const sheet = workbook.addWorksheet("CCA_Input");
    sheet.addRow(columns);
    computed.forEach((row, index) => {
      const source: Row = { ...row, Statut: statuses[index] ?? row.Statut ?? null };
      sheet.addRow(columns.map((header) => value(source[header], header, custom)));
    });
    const totals = computeCcaTotals(computed);
    const totalValues: OutValue[] = new Array(columns.length).fill(null);
    totalValues[0] = CCA_TOTAL_LABEL;
    totalValues[columns.indexOf("Montant HT")] = Number(totals.totalHt);
    totalValues[columns.indexOf("CCA")] = Number(totals.totalCca);
    totalValues[columns.indexOf("Charge de l'exercice")] = Number(totals.totalCharge);
    sheet.addRow(totalValues);
    const totalRow = sheet.rowCount;
    styleSheet(sheet, columns, {
      widths: INPUT_WIDTH_BY_HEADER,
      numberFormat: (header) =>
        numberFormat(header) ?? (custom.get(header)?.kind === "date" ? DATE_FORMAT : undefined),
      autoFilterLastRow: totalRow - 1,
    });
    fillRow(sheet, totalRow, columns.length, YELLOW_FILL, true);
  }
  if (variant === "ecriture" || variant === "both") {
    writeJournalSheet(workbook, "CCA_Ecriture", journal.lines, balance, {
      widths: JOURNAL_WIDTHS,
      greyAccounts: new Set([CCA_ACCOUNT]),
      totalFill: YELLOW_FILL,
      numberFormat,
      filterOnDataOnly: true,
    });
  }
  if (variant === "both" && input.report != null) {
    addReportSheet(workbook, "CCA_Import_Rapport", input.report, { Élément: 25, Valeur: 100 });
  }
  return workbook;
}
