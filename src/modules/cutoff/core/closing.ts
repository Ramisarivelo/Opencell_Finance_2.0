import { addMonths, type IsoDate, type IsoMonth, lastDay } from "@/lib/core/dates";

/** Port de `cutoff/closing.py` : mois de clôture et date de fin de mois. */

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isClosingMonth(value: unknown): value is IsoMonth {
  if (typeof value !== "string" || !MONTH.test(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 1900 && year <= 9999;
}

export function closingDateFromMonth(month: IsoMonth): IsoDate {
  if (!isClosingMonth(month))
    throw new Error(`Mois de clôture illisible : ${month}. Format attendu AAAA-MM.`);
  return lastDay(month);
}

/** Mois de l'année précédente, courante et suivante (fenêtre glissante). */
export function rollingClosingMonths(today: IsoDate): IsoMonth[] {
  const year = Number(today.slice(0, 4));
  const months: IsoMonth[] = [];
  for (let y = year - 1; y <= year + 1; y++) {
    for (let m = 1; m <= 12; m++) months.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return months;
}

/** Mois antérieurs à la fenêtre glissante (option « Mois antérieur… »), du plus récent au plus ancien. */
export function historicalClosingMonths(today: IsoDate): IsoMonth[] {
  const year = Number(today.slice(0, 4));
  const months: IsoMonth[] = [];
  for (let y = year - 2; y >= 2000; y--) {
    for (let m = 12; m >= 1; m--) months.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return months;
}

/** Mois de clôture par défaut : le mois précédant la date du jour. */
export function defaultClosingMonth(today: IsoDate): IsoMonth {
  return addMonths(today.slice(0, 7), -1);
}

/** FAE « préparer le mois suivant » : fin du mois qui suit la clôture de référence. */
export function nextClosingDate(closingDate: IsoDate): IsoDate {
  return lastDay(addMonths(closingDate.slice(0, 7), 1));
}

/** Mois numérique sans zéro (« 8 ») utilisé dans les libellés de pièce. */
export function pieceMonth(closingDate: IsoDate): string {
  return String(Number(closingDate.slice(5, 7)));
}
