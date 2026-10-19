import { useFormat } from "@/i18n/use-format";
import { toDecimal } from "@/lib/core/money";

type Amount = string | number | { toString(): string } | null | undefined;

/**
 * Montants entiers du module dans la langue de l'interface (mêmes règles que `ui/format.tsx`,
 * dont les fonctions restent en français) : arrondi à l'affichage seulement, « — » si vide.
 */
export function useAmounts() {
  const f = useFormat();
  const int = (value: Amount): string => {
    const decimal = toDecimal(value ?? null);
    if (decimal === null) return "—";
    return f.number(decimal.toDecimalPlaces(0).isZero() ? 0 : decimal, 0);
  };
  const eur = (value: Amount): string => {
    const decimal = toDecimal(value ?? null);
    if (decimal === null) return "—";
    return f.money(decimal.toDecimalPlaces(0).isZero() ? 0 : decimal, 0);
  };
  const signedEur = (value: Amount): string => {
    const decimal = toDecimal(value ?? null);
    if (decimal === null) return "—";
    const text = eur(decimal);
    return decimal.gt(0) && decimal.toDecimalPlaces(0).gt(0) ? `+${text}` : text;
  };
  /** « janv. 26 » / « Jan 26 » : étiquette d'axe compacte. */
  const shortMonth = (month: string): string => {
    const [y, m] = month.split("-");
    return `${f.monthName(Number(m))} ${y.slice(2)}`;
  };
  return { f, int, eur, signedEur, shortMonth };
}
