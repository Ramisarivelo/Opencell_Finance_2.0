import Decimal from "decimal.js";
import { diffDays, type IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { money } from "../core/journal";
import { PD_ZERO, parseAmount, parseDate, pd, roundMoney } from "../core/parsing";
import type { Row } from "../core/types";

/**
 * Moteur pur des produits constatés d'avance (port de `cutoff/pca.py`).
 * Une seule division décimale pour le CA P/L ; le PCA est obtenu par
 * différence pour garantir CA P/L + PCA bilan = Montant HT au centime près.
 */

function asDate(value: unknown, label: string): IsoDate {
  let parsed: IsoDate | null;
  try {
    parsed = parseDate(value);
  } catch {
    throw new Error(`${label} invalide : ${String(value)}.`);
  }
  if (parsed === null) throw new Error(`${label} obligatoire.`);
  return parsed;
}

/** Jours calendaires, début et fin inclus. */
export function periodDays(start: unknown, end: unknown): number {
  const days = diffDays(asDate(start, "Date début"), asDate(end, "Date fin")) + 1;
  if (days <= 0) throw new Error("La date de fin doit être postérieure ou égale à la date de début.");
  return days;
}

/** Jours écoulés à la clôture, bornés à la période. */
export function elapsedDays(start: unknown, end: unknown, closing: unknown): number {
  const from = asDate(start, "Date début");
  const to = asDate(end, "Date fin");
  const close = asDate(closing, "Date de clôture");
  const total = diffDays(from, to) + 1;
  if (total <= 0) throw new Error("La date de fin doit être postérieure ou égale à la date de début.");
  if (close < from) return 0;
  if (close >= to) return total;
  return diffDays(from, close) + 1;
}

export type PcaComputed = {
  jours: number | null;
  ecoules: number | null;
  prorata: Dec | null;
  caPl: Dec | null;
  pcaBilan: Dec | null;
};

const EMPTY: PcaComputed = { jours: null, ecoules: null, prorata: null, caPl: null, pcaBilan: null };

/** Calcule une ligne ; toute donnée manquante ou invalide rend des valeurs nulles. */
export function computePcaRow(row: Row, closingDate: unknown): PcaComputed {
  try {
    const amount = parseAmount(row["Montant HT"]);
    if (amount === null) return EMPTY;
    const jours = periodDays(row["Date début"], row["Date fin"]);
    const ecoules = elapsedDays(row["Date début"], row["Date fin"], closingDate);
    const caPl = roundMoney(amount.times(ecoules).div(jours));
    const pcaBilan = amount.minus(caPl);
    const prorata = pd(ecoules).div(jours).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    return { jours, ecoules, prorata, caPl, pcaBilan };
  } catch {
    return EMPTY;
  }
}

/** Recalcule les colonnes PCA (idempotent) ; les autres colonnes sont conservées. */
export function applyPca(rows: Row[], closingDate: IsoDate): Row[] {
  asDate(closingDate, "Date de clôture");
  return rows.map((row) => {
    const computed = computePcaRow(row, closingDate);
    return {
      ...row,
      Jours: computed.jours === null ? null : String(computed.jours),
      Prorata: computed.prorata === null ? null : computed.prorata.toFixed(4),
      "CA P/L": computed.caPl === null ? null : computed.caPl.toFixed(2),
      "PCA bilan": computed.pcaBilan === null ? null : computed.pcaBilan.toFixed(),
    };
  });
}

function sumColumn(rows: Row[], column: string): Dec {
  let total = PD_ZERO;
  for (const row of rows) {
    try {
      const amount = parseAmount(row[column]);
      if (amount !== null) total = total.plus(amount);
    } catch {
      // Valeur illisible : ignorée dans les totaux, signalée par la validation.
    }
  }
  return roundMoney(total);
}

export function computePcaTotals(rows: Row[]) {
  const totalHt = sumColumn(rows, "Montant HT");
  const totalCa = sumColumn(rows, "CA P/L");
  const totalPca = sumColumn(rows, "PCA bilan");
  return {
    totalHt: money(totalHt),
    totalCa: money(totalCa),
    totalPca: money(totalPca),
    coherent: totalHt.eq(roundMoney(totalCa.plus(totalPca))),
  };
}
