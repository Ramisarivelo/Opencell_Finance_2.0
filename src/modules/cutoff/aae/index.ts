import type { CutoffEngine } from "../core/engine";
import { applyAae, computeAaeTotals } from "./calc";
import { exportAae } from "./export";
import { reconcileAae, toAaeRows } from "./import";
import { buildAaeJournal } from "./journal";
import { AAE_GRID_COLUMNS, AAE_JOURNAL_CODE, AAE_SPEC, ALLOWED_AAE_REVENUE_ACCOUNTS } from "./schema";
import { validateAae } from "./validation";

export const aaeEngine: CutoffEngine = {
  code: "AAE",
  label: "Avoirs à établir",
  domain: "ventes",
  journalCode: AAE_JOURNAL_CODE,
  columns: AAE_GRID_COLUMNS,
  accountOptions: ALLOWED_AAE_REVENUE_ACCOUNTS,
  newRow: () => ({}),
  compute: (rows, context) => applyAae(rows, context.vat),
  // Référentiel TVA issu de Fact_Revenue : un écart de taux n'est qu'un avertissement.
  validate: (computed, context) =>
    validateAae(computed, context.closingDate, context.vat, { vatMismatchSeverity: "avertissement" }),
  buildJournal: (computed, context, validation) =>
    buildAaeJournal(computed, context.closingDate, validation.statuses, validation.hasBlocking),
  totals: (computed) => {
    const totals = computeAaeTotals(computed);
    return {
      items: [
        { key: "ht", label: "Total HT", value: totals.totalHt },
        { key: "tva", label: "TVA", value: totals.totalVat },
        { key: "ttc", label: "TTC", value: totals.totalTtc },
      ],
      coherent: totals.coherent,
      coherenceMessage: totals.coherent
        ? "Contrôle cohérent : TTC = Total HT + TVA."
        : "Incohérence des totaux : TTC est différent de Total HT + TVA.",
    };
  },
  exportWorkbook: ({ computed, statuses, journal, variant, context, customColumns }) =>
    exportAae({ computed, statuses, journal, variant, customColumns, report: context.report }),
  importSpec: AAE_SPEC,
  importRows: (detection, options) => {
    const { rows, warnings, controls } = toAaeRows(detection, {
      defaultAccount: options.defaultAccount,
      confirmType: options.confirmType,
    });
    return { rows, warnings, reconciliation: reconcileAae(rows, controls, detection, options.vat) };
  },
  reconcile: (rows, detection, context) => {
    // Les contrôles TVA/TTC par ligne sont relus dans la détection (mêmes positions).
    let controls: ReturnType<typeof toAaeRows>["controls"] = [];
    try {
      controls = toAaeRows(detection, { confirmType: true }).controls;
    } catch {
      controls = [];
    }
    return reconcileAae(rows, controls, detection, context.vat);
  },
};
