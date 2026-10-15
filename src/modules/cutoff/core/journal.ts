import type { Dec } from "@/lib/core/money";
import { accountText, cell, MONEY_PLACES, PD_ZERO, roundMoney, toDec } from "./parsing";
import type { Balance, JournalLine, Row, RowStatus } from "./types";

/** Outils communs aux générateurs d'écritures (blocs, équilibre, garde-fou d'export). */

export const JOURNAL_COLUMNS = [
  "Date",
  "Code journal",
  "Numéro de compte",
  "Libellé de pièce",
  "Libellé de ligne",
  "Débit",
  "Crédit",
  "Famille de catégories",
  "Catégorie",
] as const;

export const PUBLISHABLE_STATUSES = new Set<RowStatus>(["valide", "valide_avertissement"]);

function sumColumn(lines: JournalLine[], key: "debit" | "credit"): Dec {
  let total = PD_ZERO;
  for (const line of lines) {
    const value = toDec(line[key]);
    if (value !== null) total = total.plus(value);
  }
  return roundMoney(total);
}

/** `check_balance` : équilibre de toute l'écriture en décimal exact. */
export function checkBalance(lines: JournalLine[]): Balance {
  const debit = sumColumn(lines, "debit");
  const credit = sumColumn(lines, "credit");
  const difference = roundMoney(debit.minus(credit));
  return {
    totalDebit: debit.toFixed(MONEY_PLACES),
    totalCredit: credit.toFixed(MONEY_PLACES),
    difference: difference.toFixed(MONEY_PLACES),
    balanced: difference.isZero(),
  };
}

/** `_source_line` : « Ligne fichier » de l'import, sinon numéro de ligne de grille. */
export function sourceLine(row: Row, fallback: number): number | string {
  const value = cell(row, "Ligne fichier");
  if (value === null || value === undefined || String(value).trim() === "") return fallback;
  try {
    const number = toDec(value);
    if (number?.isInteger()) return number.toNumber();
  } catch {
    // Valeur textuelle conservée.
  }
  return String(value);
}

export function money(value: Dec): string {
  return roundMoney(value).toFixed(MONEY_PLACES);
}

export function rowAccount(row: Row, ...names: string[]): string {
  return accountText(cell(row, ...names));
}

/** Somme d'une colonne (lignes vides ignorées), arrondie au centime. */
export function sumRows(rows: Row[], column: string, parse: (value: unknown) => Dec | null = toDec): Dec {
  let total = PD_ZERO;
  for (const row of rows) {
    let value: Dec | null = null;
    try {
      value = parse(row[column]);
    } catch {
      value = null;
    }
    if (value !== null) total = total.plus(value);
  }
  return roundMoney(total);
}
