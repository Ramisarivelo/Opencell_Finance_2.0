import type { CutoffEngine } from "../core/engine";
import { applyCca, computeCcaTotals } from "./calc";
import { exportCca } from "./export";
import { reconcileCca, toCcaRows } from "./import";
import { buildCcaJournal } from "./journal";
import { CCA_GRID_COLUMNS, CCA_JOURNAL_CODE, CCA_SPEC } from "./schema";
import { validateCca } from "./validation";

export const ccaEngine: CutoffEngine = {
  code: "CCA",
  label: "Charges constatées d'avance",
  domain: "achats",
  journalCode: CCA_JOURNAL_CODE,
  columns: CCA_GRID_COLUMNS,
  zeroStatusLabel: "Sans CCA",
  newRow: () => ({}),
  compute: (rows, context) => applyCca(rows, context.closingDate),
  validate: (computed, context) => validateCca(computed, context.closingDate),
  buildJournal: (computed, context, validation) =>
    buildCcaJournal(computed, context.closingDate, validation.statuses, validation.hasBlocking),
  totals: (computed) => {
    const totals = computeCcaTotals(computed);
    return {
      items: [
        { key: "ht", label: "Total HT", value: totals.totalHt },
        { key: "cca", label: "CCA", value: totals.totalCca },
        { key: "charge", label: "Charge de l'exercice", value: totals.totalCharge },
      ],
      coherent: totals.coherent,
      coherenceMessage: totals.coherent
        ? "Contrôle cohérent : Total HT = CCA + charge de l'exercice."
        : "Incohérence des totaux : Total HT est différent de CCA + charge de l'exercice.",
    };
  },
  exportWorkbook: ({ computed, statuses, journal, variant, context, customColumns }) =>
    exportCca({ computed, statuses, journal, variant, customColumns, report: context.report }),
  importSpec: CCA_SPEC,
  importRows: (detection, options) => {
    const { rows, warnings } = toCcaRows(detection, { confirmType: options.confirmType });
    return { rows, warnings, reconciliation: null };
  },
  reconcile: (rows, detection, context) => reconcileCca(rows, detection, context.closingDate),
};
