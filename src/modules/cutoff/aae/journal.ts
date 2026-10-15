import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { PUBLISHABLE_STATUSES, sourceLine } from "../core/journal";
import { accountText, cell, cleanText, parseDate, roundMoney, toDec } from "../core/parsing";
import type { JournalLine, JournalResult, Row, RowStatus } from "../core/types";
import {
  AAE_CLIENT_PREFIX_LENGTH,
  AAE_EXCEL_LABEL_SEPARATOR,
  AAE_JOURNAL_CODE,
  AAE_LABEL_SEPARATOR,
  AAE_PNL_CATEGORY,
  ACCOUNT_AAE_RECEIVABLE,
  ACCOUNT_AAE_VAT,
  aaePieceLabel,
} from "./schema";

/**
 * Écriture AAE en trois blocs (`cutoff/aae_journal.py`) : débit du produit,
 * crédit TTC du compte 419800, puis débit de TVA 445871 (omis à zéro).
 */

export type AaeJournalConfig = {
  journalCode?: string;
  receivableAccount?: string;
  vatAccount?: string;
  pnlCategory?: string;
  omitZeroVat?: boolean;
  formatExcel?: boolean;
};

export function aaeLineLabel(row: Row, formatExcel = false): string {
  const client = cleanText(cell(row, "Client")).slice(0, AAE_CLIENT_PREFIX_LENGTH).trim();
  const label = cleanText(cell(row, "Libellé facture", "Libelle facture"));
  const separator = formatExcel ? AAE_EXCEL_LABEL_SEPARATOR : AAE_LABEL_SEPARATOR;
  if (!label) return client;
  return client ? `${client}${separator}${label}` : label;
}

function decimalOrNull(value: unknown): Dec | null {
  try {
    return toDec(value);
  } catch {
    return null;
  }
}

/**
 * Les lignes valides sont prévisualisées même si une autre ligne est
 * invalide ; `exportAllowed` vaut alors false (pas d'export partiel silencieux).
 */
export function buildAaeJournal(
  rows: Row[],
  closingDate: unknown,
  statuses: readonly (RowStatus | string)[],
  hasBlockingInput: boolean,
  config: AaeJournalConfig = {},
): JournalResult {
  const cutoff = parseDate(closingDate) as IsoDate;
  if (!cutoff) throw new Error("La date de clôture est obligatoire.");
  const journalCode = config.journalCode ?? AAE_JOURNAL_CODE;
  const receivable = config.receivableAccount ?? ACCOUNT_AAE_RECEIVABLE;
  const vatAccount = config.vatAccount ?? ACCOUNT_AAE_VAT;
  const pnlCategory = config.pnlCategory ?? AAE_PNL_CATEGORY;
  const omitZeroVat = config.omitZeroVat ?? true;
  let hasBlocking = hasBlockingInput;
  const excluded: number[] = [];
  const retained: {
    position: number;
    line: number | string;
    row: Row;
    ht: Dec;
    vat: Dec;
    ttc: Dec;
    account: string;
    label: string;
  }[] = [];

  rows.forEach((row, position) => {
    const line = position + 1;
    if (!PUBLISHABLE_STATUSES.has(String(statuses[position] ?? "") as RowStatus)) {
      excluded.push(line);
      return;
    }
    const ht = decimalOrNull(cell(row, "Montant HT"));
    const vat = decimalOrNull(cell(row, "TVA"));
    const ttc = decimalOrNull(cell(row, "TTC"));
    if (ht === null || vat === null || ttc === null) {
      // Une ligne annoncée valide sans montant calculé est incohérente.
      hasBlocking = true;
      excluded.push(line);
      return;
    }
    const htRounded = roundMoney(ht);
    if (htRounded.isZero()) {
      excluded.push(line);
      return;
    }
    const account = accountText(cell(row, "N° compte", "Compte", "Compte général"));
    if (!account) {
      hasBlocking = true;
      excluded.push(line);
      return;
    }
    retained.push({
      position,
      line: sourceLine(row, line),
      row,
      ht: htRounded,
      vat: roundMoney(vat),
      ttc: roundMoney(ttc),
      account,
      label: aaeLineLabel(row, config.formatExcel ?? false),
    });
  });

  const piece = aaePieceLabel(Number(cutoff.slice(5, 7)));
  const lines: JournalLine[] = [];
  const common = (item: (typeof retained)[number]) => ({
    date: cutoff,
    journalCode,
    pieceLabel: piece,
    lineLabel: item.label,
    sourceLine: item.line,
    position: item.position,
  });
  // Bloc 1 : débit des comptes de produit.
  for (const item of retained) {
    lines.push({
      ...common(item),
      account: item.account,
      debit: item.ht.toFixed(2),
      credit: null,
      family: pnlCategory,
      category: cleanText(cell(item.row, "Code analytique", "Analytique")) || null,
    });
  }
  // Bloc 2 : crédit de la dette envers le client.
  for (const item of retained) {
    lines.push({
      ...common(item),
      account: receivable,
      debit: null,
      credit: item.ttc.toFixed(2),
      family: null,
      category: null,
    });
  }
  // Bloc 3 : débit de TVA, omis à zéro par défaut.
  for (const item of retained) {
    if (omitZeroVat && item.vat.isZero()) continue;
    lines.push({
      ...common(item),
      account: vatAccount,
      debit: item.vat.toFixed(2),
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
