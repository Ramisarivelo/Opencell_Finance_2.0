import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { PUBLISHABLE_STATUSES, sourceLine } from "../core/journal";
import { accountText, cell, cleanText, isBlank, parseDate, roundMoney, toDec } from "../core/parsing";
import type { JournalLine, JournalResult, Row, RowStatus } from "../core/types";
import { ACCOUNT_PCA, PCA_JOURNAL_CODE, PCA_PNL_CATEGORY, pcaLineLabel, pcaPieceLabel } from "./schema";

/** Écriture PCA en deux blocs (`cutoff/pca_journal.py`). */

export type PcaJournalConfig = {
  journalCode?: string;
  pcaAccount?: string;
  pnlCategory?: string;
  ignoreZeroPca?: boolean;
  formatExcel?: boolean;
};

export function buildPcaJournal(
  rows: Row[],
  closingDate: unknown,
  statuses: readonly (RowStatus | string)[],
  hasBlockingInput: boolean,
  config: PcaJournalConfig = {},
): JournalResult {
  const cutoff = parseDate(closingDate) as IsoDate;
  if (!cutoff) throw new Error("La date de clôture est obligatoire.");
  const journalCode = config.journalCode ?? PCA_JOURNAL_CODE;
  const pcaAccount = config.pcaAccount ?? ACCOUNT_PCA;
  const pnlCategory = config.pnlCategory ?? PCA_PNL_CATEGORY;
  const ignoreZero = config.ignoreZeroPca ?? true;
  let hasBlocking = hasBlockingInput;
  const excluded: number[] = [];
  const retained: {
    position: number;
    line: number | string;
    row: Row;
    pca: Dec;
    account: string;
    label: string;
  }[] = [];

  rows.forEach((row, position) => {
    const status = String(statuses[position] ?? "");
    const line = position + 1;
    const publishable =
      PUBLISHABLE_STATUSES.has(status as RowStatus) || (status === "sans_pca" && !ignoreZero);
    if (!publishable) {
      excluded.push(line);
      return;
    }
    let pca: Dec | null;
    try {
      pca = toDec(cell(row, "PCA bilan"));
    } catch {
      pca = null;
    }
    if (pca === null) {
      // Une ligne annoncée valide sans montant calculé est incohérente.
      hasBlocking = true;
      excluded.push(line);
      return;
    }
    pca = roundMoney(pca);
    if (ignoreZero && pca.isZero()) {
      excluded.push(line);
      return;
    }
    const account = accountText(cell(row, "Compte"));
    if (!account) {
      hasBlocking = true;
      excluded.push(line);
      return;
    }
    const client = isBlank(cell(row, "Client")) ? "" : cleanText(cell(row, "Client"));
    const invoice = isBlank(cell(row, "N° facture")) ? "" : cleanText(cell(row, "N° facture"));
    retained.push({
      position,
      line: sourceLine(row, line),
      row,
      pca,
      account,
      label: pcaLineLabel(client, invoice, config.formatExcel ?? false),
    });
  });

  const piece = pcaPieceLabel(Number(cutoff.slice(5, 7)));
  const lines: JournalLine[] = [];
  const common = (item: (typeof retained)[number]) => ({
    date: cutoff,
    journalCode,
    pieceLabel: piece,
    lineLabel: item.label,
    sourceLine: item.line,
    position: item.position,
  });
  for (const item of retained) {
    lines.push({
      ...common(item),
      account: item.account,
      debit: item.pca.toFixed(2),
      credit: null,
      family: pnlCategory,
      category: cleanText(cell(item.row, "Code analytique")) || null,
    });
  }
  for (const item of retained) {
    lines.push({
      ...common(item),
      account: pcaAccount,
      debit: null,
      credit: item.pca.toFixed(2),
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
