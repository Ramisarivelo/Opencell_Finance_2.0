import Decimal from "decimal.js";
import { diffDays, type IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { money } from "../core/journal";
import { PD_ZERO, parseDate, pd, roundMoney, toDec } from "../core/parsing";
import type { Row } from "../core/types";
import { CCA_CALCULATED_KEY, CCA_FORCE_ENABLED } from "./schema";

/**
 * Moteur pur des charges constatées d'avance (port de `cutoff/cca.py`).
 * Jours calendaires inclusifs ; le CCA retenu est le CCA forcé s'il est saisi
 * et autorisé, sinon HT × jours restants / jours période arrondi au centime.
 */

export type CcaCalcConfig = { forceEnabled?: boolean };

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

/** Durée calendaire inclusive de la période. */
export function periodDays(start: unknown, end: unknown): number {
  const days = diffDays(asDate(start, "Date début"), asDate(end, "Date fin")) + 1;
  if (days <= 0) throw new Error("La date de fin doit être postérieure ou égale à la date de début.");
  return days;
}

/** Jours restant après la clôture : `fin - clôture`, bornés à la période. */
export function remainingDays(start: unknown, end: unknown, closing: unknown): number {
  const from = asDate(start, "Date début");
  const to = asDate(end, "Date fin");
  const close = asDate(closing, "Date de clôture");
  const total = diffDays(from, to) + 1;
  if (total <= 0) throw new Error("La date de fin doit être postérieure ou égale à la date de début.");
  if (close < from) return total;
  if (close >= to) return 0;
  return diffDays(close, to);
}

export type CcaComputed = {
  joursPeriode: number | null;
  joursRestants: number | null;
  prorata: Dec | null;
  ccaCalcule: Dec | null;
  cca: Dec | null;
  charge: Dec | null;
};

const EMPTY: CcaComputed = {
  joursPeriode: null,
  joursRestants: null,
  prorata: null,
  ccaCalcule: null,
  cca: null,
  charge: null,
};

/** Calcule une ligne ; toute donnée manquante ou invalide rend des valeurs nulles. */
export function computeCcaRow(row: Row, closingDate: unknown, config: CcaCalcConfig = {}): CcaComputed {
  try {
    const raw = toDec(row["Montant HT"]);
    if (raw === null) return { ...EMPTY };
    const amount = pd(raw);
    const days = periodDays(row["Date début"], row["Date fin"]);
    const rest = remainingDays(row["Date début"], row["Date fin"], closingDate);
    const prorata = pd(rest).div(days).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    const calculated = roundMoney(amount.times(rest).div(days));
    const forceEnabled = config.forceEnabled ?? CCA_FORCE_ENABLED;
    const forced = forceEnabled ? toDec(row["CCA forcé"] ?? null) : null;
    const cca = roundMoney(forced ?? calculated);
    const charge = roundMoney(amount.minus(forced ?? calculated));
    return { joursPeriode: days, joursRestants: rest, prorata, ccaCalcule: calculated, cca, charge };
  } catch {
    return { ...EMPTY };
  }
}

/** Recalcule les colonnes CCA (idempotent) ; les autres colonnes sont conservées. */
export function applyCca(rows: Row[], closingDate: IsoDate, config: CcaCalcConfig = {}): Row[] {
  asDate(closingDate, "Date de clôture");
  return rows.map((row) => {
    const computed = computeCcaRow(row, closingDate, config);
    return {
      ...row,
      "Jours période": computed.joursPeriode === null ? null : String(computed.joursPeriode),
      "Jours restants": computed.joursRestants === null ? null : String(computed.joursRestants),
      Prorata: computed.prorata === null ? null : computed.prorata.toFixed(4),
      CCA: computed.cca === null ? null : computed.cca.toFixed(2),
      "Charge de l'exercice": computed.charge === null ? null : computed.charge.toFixed(2),
      [CCA_CALCULATED_KEY]: computed.ccaCalcule === null ? null : computed.ccaCalcule.toFixed(2),
    };
  });
}

function sumColumn(rows: Row[], column: string): Dec {
  let total = PD_ZERO;
  for (const row of rows) {
    try {
      const amount = toDec(row[column] ?? null);
      if (amount !== null) total = total.plus(amount);
    } catch {
      // Valeur illisible : ignorée dans les totaux, signalée par la validation.
    }
  }
  return roundMoney(total);
}

/** Totaux et contrôle HT = CCA + charge de l'exercice. */
export function computeCcaTotals(rows: Row[]) {
  const totalHt = sumColumn(rows, "Montant HT");
  const totalCca = sumColumn(rows, "CCA");
  const totalCharge = sumColumn(rows, "Charge de l'exercice");
  return {
    totalHt: money(totalHt),
    totalCca: money(totalCca),
    totalCharge: money(totalCharge),
    coherent: totalHt.eq(roundMoney(totalCca.plus(totalCharge))),
  };
}
