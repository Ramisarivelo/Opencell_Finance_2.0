import Decimal from "decimal.js";

/**
 * Montants exacts : jamais de `number` pour un calcul comptable.
 *
 * `Decimal.ROUND_HALF_UP` de decimal.js arrondit « demi loin de zéro », comme
 * `ROUND_HALF_UP` de Python : -2,5 → -3. Les règles de l'ancienne application
 * sont donc conservées au centime près.
 */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

export const ZERO = new D(0);
const MONEY_PLACES = 2;

/** Convertit une valeur saisie / importée en Decimal, `null` si vide. Lève si illisible. */
export function toDecimal(value: unknown): Dec | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") throw new Error("Une valeur booléenne n'est pas un montant valide.");
  if (value instanceof D) return value;
  if (Decimal.isDecimal(value)) return new D((value as Decimal).toString());
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Valeur numérique non finie : ${value}.`);
    // Passer par la représentation la plus courte évite 0.1 + 0.2 = 0.30000000000000004.
    return new D(String(value));
  }
  const text = String(value)
    .trim()
    .replace(/[\s\p{Zs}]/gu, "")
    .replace(",", ".");
  if (text === "") return null;
  const percent = text.endsWith("%");
  let result: Dec;
  try {
    result = new D(percent ? text.slice(0, -1) : text);
  } catch {
    throw new Error(`Valeur numérique illisible : ${String(value)}.`);
  }
  if (!result.isFinite()) throw new Error(`Valeur numérique non finie : ${String(value)}.`);
  return percent ? result.div(100) : result;
}

/** Comme `toDecimal` mais 0 si vide. */
export function dec(value: unknown): Dec {
  return toDecimal(value) ?? ZERO;
}

/** Arrondi au centime, demi loin de zéro. */
export function roundMoney(value: unknown): Dec {
  const decimal = toDecimal(value);
  if (decimal === null) throw new Error("Un montant est nécessaire pour l'arrondi.");
  return decimal.toDecimalPlaces(MONEY_PLACES, Decimal.ROUND_HALF_UP);
}

export function sum(values: Iterable<unknown>): Dec {
  let total = ZERO;
  for (const value of values) total = total.plus(dec(value));
  return total;
}

/** Sérialisation stable pour la base (`numeric`) et le JSON : "1234.50". */
export function moneyString(value: unknown): string {
  return roundMoney(value).toFixed(MONEY_PLACES);
}

/** Valeur pour Excel / graphiques uniquement (jamais pour calculer). */
export function toNumber(value: unknown): number {
  return dec(value).toNumber();
}
