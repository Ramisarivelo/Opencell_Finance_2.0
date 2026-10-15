import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { PUBLISHABLE_STATUSES } from "../core/journal";
import { accountText, isBlank, roundMoney, toDec } from "../core/parsing";
import type { JournalLine, JournalResult, Row, RowStatus } from "../core/types";
import { applyFae } from "./calc";
import {
  ACCOUNT_FAE_RECEIVABLE,
  ACCOUNT_FAE_VAT,
  FAE_JOURNAL_CODE,
  FAE_PNL_CATEGORY,
  faePieceLabel,
} from "./schema";
import { normalizeClient } from "./validation";

/** Écriture FAE en trois blocs : produits, 4181, TVA (`cutoff/journal.py`). */

export type FaeJournalConfig = {
  journalCode?: string;
  receivableAccount?: string;
  vatAccount?: string;
  omitZeroVat?: boolean;
};

export function faeLineLabel(row: Row): string {
  // Ligne reprise du grand livre : le libellé de la ligne Pennylane est déjà complet
  // (« prestation \ période \ client ») et n'est pas préfixé une seconde fois.
  if (String(row.Source ?? "").startsWith("Pennylane")) return String(row["Libellé facture"] ?? "").trim();
  const client = normalizeClient(row.Client).slice(0, 6).trim();
  const label = String(row["Libellé facture"] ?? "").trim();
  return `${client} ${label}`.trim();
}

export function buildFaeJournal(
  rows: Row[],
  closingDate: IsoDate,
  statuses: readonly (RowStatus | string)[],
  hasBlockingInput: boolean,
  config: FaeJournalConfig = {},
): JournalResult {
  const journalCode = config.journalCode ?? FAE_JOURNAL_CODE;
  const receivable = config.receivableAccount ?? ACCOUNT_FAE_RECEIVABLE;
  const vatAccount = config.vatAccount ?? ACCOUNT_FAE_VAT;
  const omitZeroVat = config.omitZeroVat ?? true;
  const excluded: number[] = [];
  const retained: {
    position: number;
    line: number;
    row: Row;
    ht: Dec;
    vat: Dec;
    ttc: Dec;
    account: string;
  }[] = [];
  rows.forEach((row, position) => {
    const status = String(statuses[position] ?? "");
    const line = position + 1;
    if (!PUBLISHABLE_STATUSES.has(status as RowStatus)) {
      if (status === "exclue" || status === "invalide") excluded.push(line);
      return;
    }
    const ht = toDec(row["Montant HT"]);
    const vat = toDec(row.TVA);
    const ttc = toDec(row.TTC);
    if (ht === null || vat === null || ttc === null) {
      throw new Error(`Ligne ${line} valide mais montant HT/TVA/TTC absent.`);
    }
    const account = accountText(row["N° compte"]);
    if (!account) throw new Error(`Ligne ${line} valide mais numéro de compte absent.`);
    retained.push({
      position,
      line,
      row,
      ht: roundMoney(ht),
      vat: roundMoney(vat),
      ttc: roundMoney(ttc),
      account,
    });
  });

  const piece = faePieceLabel(Number(closingDate.slice(5, 7)));
  const common = (item: (typeof retained)[number]) => ({
    date: closingDate,
    journalCode,
    pieceLabel: piece,
    lineLabel: faeLineLabel(item.row),
    sourceLine: item.line,
    position: item.position,
  });
  const lines: JournalLine[] = [];
  for (const item of retained) {
    lines.push({
      ...common(item),
      account: item.account,
      debit: null,
      credit: item.ht.toFixed(2),
      family: FAE_PNL_CATEGORY,
      category: String(item.row["Code analytique"] ?? "").trim() || null,
    });
  }
  for (const item of retained) {
    lines.push({
      ...common(item),
      account: receivable,
      debit: item.ttc.toFixed(2),
      credit: null,
      family: null,
      category: null,
    });
  }
  for (const item of retained) {
    if (omitZeroVat && item.vat.isZero()) continue;
    lines.push({
      ...common(item),
      account: vatAccount,
      debit: null,
      credit: item.vat.toFixed(2),
      family: null,
      category: null,
    });
  }
  return {
    lines,
    hasBlocking: hasBlockingInput,
    exportAllowed: !hasBlockingInput,
    excludedLines: excluded,
    sourceLineCount: rows.length,
    retainedLineCount: retained.length,
  };
}

/**
 * `generate_prepared_fae` : génération locale 706/4181/44587 pour une FAE
 * reprise des lignes comptables Pennylane. Client, libellé et code
 * analytique sont obligatoires, compte 706 et HT strictement positif ; le
 * libellé de ligne est le libellé de facture et les deux crédits portent la
 * catégorie Destination P&L.
 */
export function generatePreparedFae(
  rows: Row[],
  closingDate: IsoDate,
): { computed: Row[]; journal: JournalResult } {
  const computed = applyFae(rows, {});
  if (!computed.length) throw new Error("Aucune ligne produit FAE à générer.");
  computed.forEach((row, index) => {
    const position = index + 1;
    for (const name of ["Client", "Libellé facture", "Code analytique"]) {
      if (isBlank(row[name])) throw new Error(`Ligne ${position} : ${name} obligatoire.`);
    }
    if (String(row["N° compte"] ?? "") !== "706")
      throw new Error(`Ligne ${position} : compte produit attendu 706.`);
    let amount: Dec | null = null;
    try {
      amount = toDec(row["Montant HT"]);
    } catch {
      amount = null;
    }
    if (amount === null || !amount.gt(0)) {
      throw new Error(`Ligne ${position} : HT strictement positif obligatoire.`);
    }
  });
  const journal = buildFaeJournal(
    computed,
    closingDate,
    computed.map(() => "valide"),
    false,
  );
  journal.lines = journal.lines.map((line) => {
    const source = computed[Number(line.sourceLine) - 1];
    const credited = line.credit !== null && !toDec(line.credit)?.isZero();
    return {
      ...line,
      lineLabel: String(source["Libellé facture"] ?? ""),
      family: credited ? FAE_PNL_CATEGORY : null,
      category: credited ? String(source["Code analytique"] ?? "") : null,
    };
  });
  return { computed, journal };
}
