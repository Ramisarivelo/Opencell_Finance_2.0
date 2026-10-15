import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { money } from "../core/journal";
import { isBlank, PD_ZERO, parseLooseDate, roundMoney, toDec } from "../core/parsing";
import type { Row } from "../core/types";
import { type VatReferential, vatRateFor } from "../core/vat";

/** Calculs FAE (`cutoff/fae.py`) : TVA et TTC en décimal exact, arrondi demi supérieur. */

/** `_rate` : « 0,2 », « 20 », « 20 % » → ratio ; lève hors de 0 à 100 %. */
export function faeRate(value: unknown): Dec | null {
  if (isBlank(value)) return null;
  const text = String(value).trim();
  const percent = text.endsWith("%");
  let decimal = toDec(percent ? text.replace(/%+$/, "") : text);
  if (decimal === null) return null;
  if (percent || decimal.gt(1)) decimal = decimal.div(100);
  if (decimal.lt(0) || decimal.gt(1)) throw new Error(`Taux de TVA hors de 0 à 100 % : ${String(value)}.`);
  return decimal;
}

export type FaeComputed = { rate: Dec | null; vat: Dec | null; ttc: Dec | null };

/**
 * Taux saisi, sinon taux client dérivé de Fact_Revenue. Un nouveau client
 * nécessite un complément explicite. Une saisie illisible laisse
 * TVA et TTC vides : la validation la signale.
 */
export function computeFaeRow(row: Row, referential: VatReferential | undefined): FaeComputed {
  let amount: Dec | null = null;
  try {
    amount = toDec(row["Montant HT"]);
  } catch {
    amount = null;
  }
  let rate: Dec | null;
  try {
    rate = faeRate(row["TVA %"]);
  } catch {
    return { rate: null, vat: null, ttc: null };
  }
  rate ??= vatRateFor(row.Client, referential);
  if (amount === null || rate === null) return { rate, vat: null, ttc: null };
  const vat = roundMoney(amount.times(rate));
  return { rate, vat, ttc: amount.plus(vat) };
}

/** Recalcule TVA % (taux appliqué), TVA et TTC sur une copie (idempotent). */
export function applyFae(rows: Row[], referential: VatReferential | undefined): Row[] {
  return rows.map((row) => {
    const computed = computeFaeRow(row, referential);
    return {
      ...row,
      "TVA %": computed.rate === null ? (row["TVA %"] ?? null) : computed.rate.toFixed(),
      TVA: computed.vat === null ? null : computed.vat.toFixed(2),
      TTC: computed.ttc === null ? null : computed.ttc.toFixed(),
    };
  });
}

function sumColumn(rows: Row[], column: string): Dec {
  let total = PD_ZERO;
  for (const row of rows) {
    try {
      const value = toDec(row[column]);
      if (value !== null) total = total.plus(value);
    } catch {
      // Valeur illisible : signalée par la validation.
    }
  }
  return roundMoney(total);
}

export function computeFaeTotals(rows: Row[]) {
  return {
    totalHt: money(sumColumn(rows, "Montant HT")),
    totalTva: money(sumColumn(rows, "TVA")),
    totalTtc: money(sumColumn(rows, "TTC")),
  };
}

/** `eligibility` : date de facturation anticipée postérieure à la clôture → éligible. */
export function faeEligibility(row: Row, closingDate: IsoDate): "eligible" | "eligible_sans_date" | "exclue" {
  let invoiceDate: IsoDate | null;
  try {
    invoiceDate = parseLooseDate(row["Date facturation anticipée"], { missingTokens: true });
  } catch {
    throw new Error(`Date de facturation illisible : ${String(row["Date facturation anticipée"])}.`);
  }
  if (invoiceDate === null) return "eligible_sans_date";
  return invoiceDate > closingDate ? "eligible" : "exclue";
}
