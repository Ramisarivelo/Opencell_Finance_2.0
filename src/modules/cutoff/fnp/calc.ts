import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { money } from "../core/journal";
import { isBlank, PD, PD_ZERO, parseDate, roundMoney, toDec } from "../core/parsing";
import type { CellValue, Row } from "../core/types";
import { safeEval } from "./expression";
import { FNP_DEFAULT_VAT_RATE, FNP_ERROR_KEY } from "./schema";

/**
 * Calculs FNP purs (port de `cutoff/fnp.py`) : HT (expression ou saisie),
 * TVA (forcée ou HT × taux), TTC. Une donnée incomplète ne devient jamais
 * un zéro ; une expression invalide ne retombe jamais sur un ancien montant.
 */

export type FnpCalcConfig = {
  /** Calcul HT actif (défaut : oui). */
  calculateHt?: boolean;
  /** TVA forcée prise en compte (défaut : oui). */
  forceVat?: boolean;
};

export type FnpComputed = {
  ht: Dec | null;
  tvaCalculee: Dec | null;
  tva: Dec | null;
  ttc: Dec | null;
  erreurCalcul: string | null;
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function expressionActive(row: Row, config: FnpCalcConfig): boolean {
  return !isBlank(row["Calcul HT"]) && (config.calculateHt ?? true);
}

/** `resolve_ht` : HT arrondi au centime et erreur explicite éventuelle. */
export function resolveHt(
  row: Row,
  closingDate: unknown,
  config: FnpCalcConfig = {},
): [Dec | null, string | null] {
  try {
    let amount: Dec | null;
    if (expressionActive(row, config)) {
      const closing = parseDate(closingDate);
      if (closing === null) throw new Error("La date de clôture est obligatoire pour Calcul HT.");
      amount = safeEval(row["Calcul HT"], { MOIS: Number(closing.slice(5, 7)) });
    } else {
      amount = toDec(row["Montant HT"]);
    }
    return [amount === null ? null : roundMoney(amount), null];
  } catch (error) {
    return [null, `Calcul HT : ${message(error)}`];
  }
}

/** `vat_rate_fraction` : taux en points de pourcentage → ratio ; lève hors de 0 à 100. */
export function vatRateFraction(row: Row): Dec | null {
  const rate = toDec(row["Taux TVA (%)"]);
  if (rate !== null && (rate.lt(0) || rate.gt(100))) {
    throw new Error("Le taux TVA doit être compris entre 0 et 100 %.");
  }
  return rate === null ? null : rate.div(new PD(100));
}

/** `compute_row` : calcule une ligne ; les données incomplètes restent nulles. */
export function computeFnpRow(row: Row, closingDate: unknown, config: FnpCalcConfig = {}): FnpComputed {
  const result: FnpComputed = { ht: null, tvaCalculee: null, tva: null, ttc: null, erreurCalcul: null };
  const [ht, error] = resolveHt(row, closingDate, config);
  result.erreurCalcul = error;
  if (error) return result;
  try {
    const rate = vatRateFraction(row);
    if (ht === null || rate === null) return result;
    const calculated = roundMoney(ht.times(rate));
    const forced = (config.forceVat ?? true) ? toDec(row["TVA forcée"]) : null;
    const retained = forced === null ? calculated : roundMoney(forced);
    return {
      ht,
      tvaCalculee: calculated,
      tva: retained,
      ttc: roundMoney(ht.plus(retained)),
      erreurCalcul: null,
    };
  } catch (caught) {
    result.erreurCalcul = `Calcul TVA : ${message(caught)}`;
    return result;
  }
}

function money2(value: Dec | null): CellValue {
  return value === null ? null : value.toFixed(2);
}

/**
 * `apply_fnp` : copies recalculées (Montant HT issu de l'expression, TVA,
 * TTC) ; l'erreur de calcul est portée par la clé technique `__erreur_calcul`.
 * Une expression invalide efface le HT ; un HT saisi illisible est conservé.
 */
export function applyFnp(
  rows: Row[],
  closingDate: IsoDate | string | null,
  config: FnpCalcConfig = {},
): Row[] {
  return rows.map((row) => {
    const [ht, error] = resolveHt(row, closingDate, config);
    const computed = computeFnpRow(row, closingDate, config);
    const active = expressionActive(row, config);
    return {
      ...row,
      "Montant HT": active || !error ? money2(ht) : (row["Montant HT"] ?? null),
      TVA: money2(computed.tva),
      TTC: money2(computed.ttc),
      [FNP_ERROR_KEY]: computed.erreurCalcul,
    };
  });
}

export type FnpTotals = { totalHt: string; totalTva: string; totalTtc: string; coherent: boolean };

/**
 * `compute_totals` : somme de toutes les lignes (montants vides ignorés).
 * Lève sur un montant illisible, sauf en mode `lenient` (affichage).
 */
export function computeFnpTotals(rows: Row[], options: { lenient?: boolean } = {}): FnpTotals {
  const sum = (column: string): Dec => {
    let total = PD_ZERO;
    for (const row of rows) {
      let value: Dec | null;
      try {
        value = toDec(row[column]);
      } catch (error) {
        if (!options.lenient) throw error;
        value = null;
      }
      if (value !== null) total = total.plus(value);
    }
    return roundMoney(total);
  };
  const ht = sum("Montant HT");
  const tva = sum("TVA");
  const ttc = sum("TTC");
  return { totalHt: money(ht), totalTva: money(tva), totalTtc: money(ttc), coherent: ttc.eq(ht.plus(tva)) };
}

function missing(value: unknown): boolean {
  return isBlank(value);
}

function equal(left: unknown, right: unknown, numeric = false): boolean {
  if (missing(left) || missing(right)) return missing(left) && missing(right);
  if (numeric) {
    try {
      const a = toDec(left);
      const b = toDec(right);
      if (a !== null && b !== null) return a.eq(b);
      return a === b;
    } catch {
      // Comparaison textuelle ci-dessous.
    }
  }
  return left === right;
}

/**
 * `resolve_ht_priority` (par ligne) : modifier le HT seul désactive
 * l'expression de la même ligne ; modifier l'expression la garde prioritaire.
 */
export function resolveHtPriority(previous: Row, next: Row): Row {
  const expression = next["Calcul HT"];
  if (
    !missing(expression) &&
    equal(expression, previous["Calcul HT"]) &&
    !equal(next["Montant HT"], previous["Montant HT"], true)
  ) {
    return { ...next, "Calcul HT": "" };
  }
  return next;
}

/** `apply_default_vat` : taux vide complété sur les lignes à HT non nul ou à expression. */
export function applyDefaultVat(rows: Row[], rate: string = FNP_DEFAULT_VAT_RATE): Row[] {
  const fallback = toDec(rate);
  if (fallback === null || fallback.lt(0) || fallback.gt(100)) {
    throw new Error("Le taux TVA par défaut doit être compris entre 0 et 100 %.");
  }
  return rows.map((row) => {
    const amount = row["Montant HT"];
    const expression = row["Calcul HT"];
    let amountPresent = !(amount === null || amount === undefined || amount === "");
    if (amountPresent) {
      try {
        const value = toDec(amount);
        amountPresent = value === null ? false : !value.isZero();
      } catch {
        // Saisie illisible : considérée comme renseignée.
      }
    }
    const expressionPresent = !(expression === null || expression === undefined || expression === "");
    if (isBlank(row["Taux TVA (%)"]) && (amountPresent || expressionPresent)) {
      return { ...row, "Taux TVA (%)": fallback.toFixed() };
    }
    return row;
  });
}

export type Reconciliation4081 = { solde4081: string | null; totalTtc: string; ecart4081: string | null };

/** `reconciliation_4081` : solde facultatif (zéro est un solde renseigné) ; écart = solde − total TTC. */
export function reconciliation4081(computed: Row[], reference: unknown): Reconciliation4081 {
  const balance = toDec(reference);
  const total = computeFnpTotals(computed).totalTtc;
  return {
    solde4081: balance === null ? null : balance.toFixed(),
    totalTtc: total,
    ecart4081: balance === null ? null : money(balance.minus(total)),
  };
}
