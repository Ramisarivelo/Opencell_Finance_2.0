import type { IsoDate, IsoMonth } from "./dates";
import { type Dec, toDecimal } from "./money";

/**
 * Formats français de la charte BIOS : « 1 234,50 », « 28,6 % », « 07/10/2026 »,
 * « 7 oct. », valeur absente « — ». Les chiffres s'affichent en IBM Plex Mono
 * (classe `figure`).
 */
const NBSP = " ";

export function frNumber(value: unknown, decimals = 2): string {
  let decimal: Dec | null;
  try {
    decimal = toDecimal(value);
  } catch {
    return "—";
  }
  if (decimal === null) return "—";
  const fixed = decimal.toFixed(decimals);
  const negative = fixed.startsWith("-");
  const [int, frac] = (negative ? fixed.slice(1) : fixed).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return `${negative ? "−" : ""}${grouped}${frac ? `,${frac}` : ""}`;
}

export function frMoney(value: unknown, decimals = 2): string {
  const text = frNumber(value, decimals);
  return text === "—" ? text : `${text}${NBSP}€`;
}

/** Montant compact pour les KPI : « 1,2 M€ », « 845 k€ ». */
export function frMoneyCompact(value: unknown): string {
  const decimal = toDecimal(value);
  if (decimal === null) return "—";
  const abs = decimal.abs();
  if (abs.gte(1_000_000)) return `${frNumber(decimal.div(1_000_000), 1)}${NBSP}M€`;
  if (abs.gte(10_000)) return `${frNumber(decimal.div(1_000), 0)}${NBSP}k€`;
  return frMoney(decimal, 0);
}

export function frPercent(ratio: unknown, decimals = 1): string {
  const decimal = toDecimal(ratio);
  if (decimal === null) return "—";
  return `${frNumber(decimal.times(100), decimals)}${NBSP}%`;
}

/** 2026-10-07 → 07/10/2026 */
export function frDate(value: IsoDate | null | undefined): string {
  if (!value) return "—";
  const [y, m, d] = value.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

const MONTHS_SHORT = [
  "janv.",
  "févr.",
  "mars",
  "avr.",
  "mai",
  "juin",
  "juil.",
  "août",
  "sept.",
  "oct.",
  "nov.",
  "déc.",
];
const MONTHS_LONG = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

/** 2026-10 → « oct. 2026 » (ou « octobre 2026 » avec `long`). */
export function frMonth(value: IsoMonth | IsoDate | null | undefined, long = false): string {
  if (!value) return "—";
  const [y, m] = value.split("-");
  const names = long ? MONTHS_LONG : MONTHS_SHORT;
  return `${names[Number(m) - 1]} ${y}`;
}

export function plural(count: number, word: string, pluralWord = `${word}s`): string {
  return `${frNumber(count, 0)} ${count > 1 ? pluralWord : word}`;
}

export function frSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${frNumber(bytes / 1024, 1)} Ko` : `${frNumber(bytes / 1024 / 1024, 1)} Mo`;
}
