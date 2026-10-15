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
import { parseDate, roundMoney, toDec } from "../core/parsing";
import type { CustomColumn, JournalResult, Row } from "../core/types";
import { computeAaeTotals } from "./calc";
import { AAE_ALL_COLUMNS, AAE_COLUMNS, ACCOUNT_AAE_RECEIVABLE } from "./schema";

/** Export AAE (`export_aae` de `export/excel.py`) : AAE_Input, AAE_Ecriture, AAE_Import_Rapport. */

const PERCENT_COLUMNS = new Set(["TVA %"]);
const MONEY_COLUMNS = new Set(["Montant HT", "TVA", "TTC", "Débit", "Crédit"]);
const DATE_COLUMNS = new Set(["Date", "Date début", "Date fin"]);
const INPUT_WIDTHS: Record<string, number> = {
  Client: 23,
  "Libellé facture": 72,
  "Montant HT": 16,
  "Code analytique": 21,
  "TVA %": 12,
  TVA: 16,
  TTC: 16,
  "N° compte": 13,
  "Date début": 14,
  "Date fin": 14,
  Raisons: 30,
  Actions: 30,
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
  if (PERCENT_COLUMNS.has(header) || header === "Ligne fichier") return excelNumber(raw);
  return excelAuto(raw, header);
}

/** Colonnes de AAE_Input : standard, personnalisées, puis Source / Ligne fichier. */
export function aaeInputColumns(customColumns: CustomColumn[]): string[] {
  const standard = new Set<string>(AAE_ALL_COLUMNS);
  return [
    ...AAE_COLUMNS,
    ...customColumns
      .map((column) => column.name)
      .filter((name) => !standard.has(name) && name !== "Statut" && !name.startsWith("__")),
    "Source",
    "Ligne fichier",
  ];
}

/** Garde-fous de l'ancienne application : date lisible, montants positifs au centime. */
function checkJournalLines(journal: JournalResult): void {
  journal.lines.forEach((line, index) => {
    try {
      if (parseDate(line.date) === null) throw new Error("La date de clôture est obligatoire.");
      for (const amount of [line.debit, line.credit]) {
        const number = toDec(amount);
        if (number !== null && (number.lt(0) || !number.eq(roundMoney(number)))) {
          throw new Error("Montant négatif ou non arrondi au centime");
        }
      }
    } catch (error) {
      throw new CutoffExportError(`Écriture AAE ligne ${index + 1} invalide : ${(error as Error).message}`);
    }
  });
}

export async function exportAae(input: {
  computed: Row[];
  statuses?: readonly string[];
  journal: JournalResult;
  variant: ExportVariant;
  customColumns: CustomColumn[];
  report?: Record<string, unknown> | null;
}): Promise<Workbook> {
  const { computed, journal, variant } = input;
  if (journal.hasBlocking || !journal.exportAllowed) {
    throw new CutoffExportError("Export AAE interdit : des erreurs bloquantes doivent être corrigées.");
  }
  checkJournalLines(journal);
  const balance = checkBalance(journal.lines);
  if (variant !== "input" && !balance.balanced) {
    throw new CutoffExportError(
      "Export de l'écriture AAE interdit : débit et crédit ne sont pas équilibrés.",
    );
  }
  const workbook = await createWorkbook();
  const custom = new Map(input.customColumns.map((column) => [column.name, column]));
  if (variant === "input" || variant === "both") {
    const columns = aaeInputColumns(input.customColumns);
    const sheet = workbook.addWorksheet("AAE_Input");
    sheet.addRow(columns);
    for (const row of computed) sheet.addRow(columns.map((header) => value(row[header], header, custom)));
    const totals = computeAaeTotals(computed);
    const totalValues: OutValue[] = new Array(columns.length).fill(null);
    totalValues[0] = "TOTAL AVOIRS À ÉTABLIR";
    totalValues[columns.indexOf("Montant HT")] = Number(totals.totalHt);
    totalValues[columns.indexOf("TVA")] = Number(totals.totalVat);
    totalValues[columns.indexOf("TTC")] = Number(totals.totalTtc);
    sheet.addRow(totalValues);
    fillRow(sheet, sheet.rowCount, columns.length, TOTAL_FILL_ROSE, true);
    styleSheet(sheet, columns, {
      widths: INPUT_WIDTHS,
      defaultWidth: (header) => Math.max(14, Math.min(72, header.length + 4)),
      numberFormat: (header) =>
        numberFormat(header) ?? (custom.get(header)?.kind === "date" ? DATE_FORMAT : undefined),
      // Le filtre exclut la ligne de total.
      autoFilterLastRow: computed.length + 1,
    });
  }
  if (variant === "ecriture" || variant === "both") {
    writeJournalSheet(workbook, "AAE_Ecriture", journal.lines, balance, {
      widths: JOURNAL_WIDTHS,
      greyAccounts: new Set([ACCOUNT_AAE_RECEIVABLE]),
      totalFill: TOTAL_FILL_ROSE,
      numberFormat,
      filterOnDataOnly: true,
    });
  }
  if (variant === "both" && input.report) {
    addReportSheet(workbook, "AAE_Import_Rapport", input.report, { Élément: 25, Valeur: 100 });
  }
  return workbook;
}
