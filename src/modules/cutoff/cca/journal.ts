import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { PUBLISHABLE_STATUSES, sourceLine } from "../core/journal";
import { accountText, cell, cleanText, parseDate, roundMoney, toDec } from "../core/parsing";
import type { JournalLine, JournalResult, Row, RowStatus } from "../core/types";
import { CCA_ACCOUNT, CCA_JOURNAL_CODE, CCA_PNL_CATEGORY, ccaPieceLabel } from "./schema";

/**
 * Écriture CCA en deux blocs (`cutoff/cca_journal.py`) : crédit des comptes
 * de charge (famille « Destination P&L » + analytique), puis débit du 486.
 */

export type CcaJournalConfig = {
  journalCode?: string;
  ccaAccount?: string;
  pnlCategory?: string;
  ignoreZeroCca?: boolean;
};

export function buildCcaJournal(
  rows: Row[],
  closingDate: unknown,
  statuses: readonly (RowStatus | string)[],
  hasBlockingInput: boolean,
  config: CcaJournalConfig = {},
): JournalResult {
  const cutoff = parseDate(closingDate) as IsoDate;
  if (!cutoff) throw new Error("La date de clôture est obligatoire.");
  const journalCode = config.journalCode ?? CCA_JOURNAL_CODE;
  const ccaAccount = config.ccaAccount ?? CCA_ACCOUNT;
  const pnlCategory = config.pnlCategory ?? CCA_PNL_CATEGORY;
  const ignoreZero = config.ignoreZeroCca ?? true;
  let hasBlocking = hasBlockingInput;
  const excluded: number[] = [];
  const retained: {
    position: number;
    line: number | string;
    account: string;
    supplier: string;
    analytic: string;
    cca: Dec;
  }[] = [];

  rows.forEach((row, position) => {
    const status = String(statuses[position] ?? "");
    const line = position + 1;
    const publishable =
      PUBLISHABLE_STATUSES.has(status as RowStatus) || (status === "sans_cca" && !ignoreZero);
    if (!publishable) {
      excluded.push(line);
      return;
    }
    let cca: Dec | null;
    try {
      cca = toDec(cell(row, "CCA"));
    } catch {
      cca = null;
    }
    if (cca === null) {
      // Une ligne annoncée valide sans montant calculé est incohérente.
      hasBlocking = true;
      excluded.push(line);
      return;
    }
    cca = roundMoney(cca);
    if (ignoreZero && cca.isZero()) {
      excluded.push(line);
      return;
    }
    const account = accountText(cell(row, "N° compte", "Compte", "Compte général"));
    const supplier = cleanText(cell(row, "Fournisseur", "Fournisseurs"));
    const analytic = cleanText(cell(row, "Analytique", "Code analytique"));
    if (!account || !supplier) {
      hasBlocking = true;
      excluded.push(line);
      return;
    }
    retained.push({ position, line: sourceLine(row, line), account, supplier, analytic, cca });
  });

  const piece = ccaPieceLabel(Number(cutoff.slice(5, 7)));
  const lines: JournalLine[] = [];
  const common = (item: (typeof retained)[number]) => ({
    date: cutoff,
    journalCode,
    pieceLabel: piece,
    lineLabel: item.supplier,
    sourceLine: item.line,
    position: item.position,
  });
  // Bloc 1 : crédit des comptes de charge.
  for (const item of retained) {
    lines.push({
      ...common(item),
      account: item.account,
      debit: null,
      credit: item.cca.toFixed(2),
      family: pnlCategory,
      category: item.analytic || null,
    });
  }
  // Bloc 2 : débit de l'actif CCA.
  for (const item of retained) {
    lines.push({
      ...common(item),
      account: ccaAccount,
      debit: item.cca.toFixed(2),
      credit: null,
      family: null,
      category: null,
    });
  }
  return {
    lines,
    hasBlocking,
    exportAllowed: !hasBlocking,
    excludedLines: excluded,
    sourceLineCount: rows.length,
    retainedLineCount: retained.length,
  };
}
