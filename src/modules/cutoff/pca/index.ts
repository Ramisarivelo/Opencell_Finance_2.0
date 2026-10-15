import type { CutoffEngine } from "../core/engine";
import { applyPca, computePcaTotals } from "./calc";
import { exportPca } from "./export";
import { reconcilePca, toPcaRows } from "./import";
import { buildPcaJournal } from "./journal";
import { ALLOWED_PCA_REVENUE_ACCOUNTS, PCA_GRID_COLUMNS, PCA_JOURNAL_CODE, PCA_SPEC } from "./schema";
import { validatePca } from "./validation";

export const pcaEngine: CutoffEngine = {
  code: "PCA",
  label: "Produits constatés d'avance",
  domain: "ventes",
  journalCode: PCA_JOURNAL_CODE,
  columns: PCA_GRID_COLUMNS,
  accountOptions: ALLOWED_PCA_REVENUE_ACCOUNTS,
  zeroStatusLabel: "Sans PCA",
  newRow: () => ({}),
  compute: (rows, context) => applyPca(rows, context.closingDate),
  validate: (computed, context) => validatePca(computed, context.closingDate),
  buildJournal: (computed, context, validation) =>
    buildPcaJournal(computed, context.closingDate, validation.statuses, validation.hasBlocking),
  totals: (computed) => {
    const totals = computePcaTotals(computed);
    return {
      items: [
        { key: "ht", label: "Total HT", value: totals.totalHt },
        { key: "ca", label: "CA P/L", value: totals.totalCa },
        { key: "pca", label: "PCA bilan", value: totals.totalPca },
      ],
      coherent: totals.coherent,
      coherenceMessage: totals.coherent
        ? "Contrôle cohérent : Total HT = CA P/L + PCA bilan."
        : "Incohérence des totaux : Total HT est différent de CA P/L + PCA bilan.",
    };
  },
  exportWorkbook: ({ computed, journal, variant, context, customColumns }) =>
    exportPca({ computed, journal, variant, customColumns, report: context.report }),
  importSpec: PCA_SPEC,
  importRows: (detection, options) => {
    const { rows, warnings } = toPcaRows(detection, { defaultAccount: options.defaultAccount });
    return { rows, warnings, reconciliation: null };
  },
  reconcile: (rows, detection, context) => reconcilePca(rows, detection, context.closingDate),
};
