import type { Dec } from "@/lib/core/money";
import { money } from "../core/journal";
import { PD_ZERO, parseRate, roundMoney, toDec } from "../core/parsing";
import type { Row } from "../core/types";
import { type VatReferential, vatRateFor } from "../core/vat";

/**
 * Calculs purs des avoirs à établir (port de `cutoff/aae.py`). Mêmes règles
 * de montant, de TVA et d'arrondi que la FAE, sans règle d'éligibilité.
 */

export type AaeComputed = { rate: Dec | null; vat: Dec | null; ttc: Dec | null; rateInvalid: boolean };

function attempt<T>(fn: () => T): { value: T | null; failed: boolean } {
  try {
    return { value: fn(), failed: false };
  } catch {
    return { value: null, failed: true };
  }
}

/** Taux effectif, TVA et TTC d'une ligne ; `rateInvalid` si le taux saisi est illisible. */
export function computeAaeRow(row: Row, referential: VatReferential | undefined): AaeComputed {
  const amount = attempt(() => toDec(row["Montant HT"])).value;
  const entered = attempt(() => parseRate(row["TVA %"]));
  // Pour l'AAE, un nouveau client doit fournir son taux : aucune TVA inventée.
  const rate = entered.failed ? null : (entered.value ?? vatRateFor(row.Client, referential));
  if (amount === null || rate === null) return { rate, vat: null, ttc: null, rateInvalid: entered.failed };
  const vat = roundMoney(amount.times(rate));
  return { rate, vat, ttc: amount.plus(vat), rateInvalid: false };
}

/** Recalcule TVA %/TVA/TTC (idempotent) ; les autres colonnes sont conservées. */
export function applyAae(rows: Row[], referential: VatReferential | undefined): Row[] {
  return rows.map((row) => {
    const computed = computeAaeRow(row, referential);
    let rate: string | null = computed.rate === null ? null : computed.rate.toFixed();
    // Un taux illisible reste tel quel pour que la validation le signale (A6).
    if (computed.rateInvalid) rate = row["TVA %"] ?? null;
    return {
      ...row,
      "TVA %": rate,
      TVA: computed.vat === null ? null : computed.vat.toFixed(2),
      TTC: computed.ttc === null ? null : computed.ttc.toFixed(2),
    };
  });
}

function sumColumn(rows: Row[], column: string): Dec {
  let total = PD_ZERO;
  for (const row of rows) {
    try {
      const amount = toDec(row[column]);
      if (amount !== null) total = total.plus(amount);
    } catch {
      // Valeur illisible : ignorée dans les totaux, signalée par la validation.
    }
  }
  return roundMoney(total);
}

/** Totaux et contrôle TTC = HT + TVA. */
export function computeAaeTotals(rows: Row[]) {
  const totalHt = sumColumn(rows, "Montant HT");
  const totalVat = sumColumn(rows, "TVA");
  const totalTtc = sumColumn(rows, "TTC");
  return {
    totalHt: money(totalHt),
    totalVat: money(totalVat),
    totalTtc: money(totalTtc),
    coherent: totalTtc.eq(roundMoney(totalHt.plus(totalVat))),
  };
}
