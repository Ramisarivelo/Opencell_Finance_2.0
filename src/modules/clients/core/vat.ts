import { D, toDecimal } from "@/lib/core/money";

/**
 * Taux de TVA : en base et dans les échanges, un ratio décimal en chaîne (« 0.2 » pour 20 %).
 * La saisie accepte « 20 », « 20 % », « 20,0 » ou « 0.2 ». Au-delà de 1, la valeur est lue en
 * pourcentage ; hors de 0–100 %, elle est refusée.
 */
export function parseVatRate(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  const text = typeof input === "string" ? input.replace("%", "").replace(",", ".").trim() : input;
  if (text === "") return null;
  let value: ReturnType<typeof toDecimal>;
  try {
    value = toDecimal(text);
  } catch {
    return null;
  }
  if (value === null) return null;
  const ratio = value.gt(1) ? value.div(100) : value;
  if (ratio.lt(0) || ratio.gt(1)) return null;
  return ratio.toDecimalPlaces(6).toFixed();
}

/** Ratio en pourcentage lisible : « 20 », « 5.5 », « 0 ». */
export function vatPercent(ratio: string | null | undefined): string | null {
  if (ratio === null || ratio === undefined || ratio === "") return null;
  const value = toDecimal(ratio);
  return value === null ? null : new D(value).times(100).toDecimalPlaces(4).toFixed();
}

/** Le module MRR ne connaît que 0 % et 20 % : tout autre taux reste inconnu pour lui. */
export function mrrVatPercent(ratio: string | null | undefined): "0" | "20" | null {
  const percent = vatPercent(ratio);
  return percent === "0" || percent === "20" ? percent : null;
}

/** Deux taux sont égaux s'ils représentent la même valeur (« 0.2 » = « 0.200000 »). */
export function sameVatRate(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = parseVatRate(a);
  const y = parseVatRate(b);
  if (x === null || y === null) return x === y;
  return new D(x).eq(new D(y));
}
