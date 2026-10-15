import { newWorkbook } from "@/lib/excel/workbook";
import { aaeEngine } from "./aae";
import type { CutoffEngine } from "./core/engine";
import { excelAuto, writeJournalSheet } from "./core/excel-export";
import { checkBalance } from "./core/journal";
import type { ActionCode } from "./core/types";
import { applyFae, computeFaeTotals } from "./fae/calc";
import { buildFaeJournal } from "./fae/journal";
import { FAE_GRID_COLUMNS } from "./fae/schema";
import { validateFae } from "./fae/validation";
import { pcaEngine } from "./pca";

function exporter(code: ActionCode, columns: string[]): CutoffEngine["exportWorkbook"] {
  return async ({ computed, journal, variant }) => {
    if (variant !== "input" && (!journal.exportAllowed || !checkBalance(journal.lines).balanced))
      throw new Error("Écriture bloquée ou déséquilibrée.");
    const book = await newWorkbook();
    if (variant !== "ecriture") {
      const sheet = book.addWorksheet(`${code}_Input`);
      sheet.addRow(columns);
      for (const row of computed) sheet.addRow(columns.map((c) => excelAuto(row[c], c)));
      sheet.columns.forEach((c) => {
        c.width = 24;
      });
      sheet.getRow(1).font = { bold: true };
    }
    if (variant !== "input")
      writeJournalSheet(book, `${code}_Ecriture`, journal.lines, checkBalance(journal.lines), {
        widths: Array(10).fill(24),
        greyAccounts: new Set(["4081", "4181"]),
        totalFill: "FFF7E2DB",
        numberFormat: (h) => (["Débit", "Crédit"].includes(h) ? "#,##0.00" : undefined),
      });
    return book;
  };
}

const faeEngine: CutoffEngine = {
  code: "FAE",
  label: "Factures à établir",
  domain: "ventes",
  journalCode: "SIT",
  columns: FAE_GRID_COLUMNS,
  newRow: () => ({ "N° compte": "706" }),
  compute: (r, c) => applyFae(r, c.vat),
  validate: (r, c) => validateFae(r, c.closingDate, c.vat, { vatMismatchSeverity: "avertissement" }),
  buildJournal: (r, c, v) => buildFaeJournal(r, c.closingDate, v.statuses, v.hasBlocking),
  totals: (r) => {
    const t = computeFaeTotals(r);
    return {
      items: [
        { key: "ht", label: "Total HT", value: t.totalHt },
        { key: "vat", label: "TVA", value: t.totalTva },
        { key: "ttc", label: "TTC", value: t.totalTtc },
      ],
      coherent: null,
    };
  },
  exportWorkbook: exporter(
    "FAE",
    FAE_GRID_COLUMNS.map((c) => c.key),
  ),
};

export const engines: Record<ActionCode, CutoffEngine> = {
  PCA: pcaEngine,
  FAE: faeEngine,
  AAE: aaeEngine,
};
