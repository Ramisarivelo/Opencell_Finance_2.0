import type { IsoDate, IsoMonth } from "./dates";
import { type Dec, toDecimal } from "./money";

/**
 * Formats d'affichage selon la langue de l'interface.
 *
 * - français : « 1 234,50 », « 1,2 M€ », « 28,6 % », « 07/10/2026 », « oct. 2026 », « 1,2 Mo » ;
 * - anglais  : « 1,234.50 », « €1.2M », « 28.6% », « 07/10/2026 » (jour/mois/année, sans ambiguïté
 *   pour les équipes en France), « Oct 2026 », « 1.2 MB ».
 *
 * Valeur absente ou illisible : « — ». Les chiffres s'affichent en IBM Plex Mono (classe `figure`).
 * Dans un composant : `const f = useFormat()` (client) ou `const f = await getFormat()` (serveur),
 * définis dans `@/i18n/use-format` (client) / `@/i18n/get-format` (serveur). Les fonctions `fr*` ci-dessous restent disponibles (français fixe)
 * pour les tests et les exports qui ne suivent pas la langue de l'interface.
 */
const NBSP = " ";

type Lang = "en" | "fr";

const MONTHS: Record<Lang, { short: string[]; long: string[] }> = {
  fr: {
    short: [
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
    ],
    long: [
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
    ],
  },
  en: {
    short: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    long: [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ],
  },
};

export function makeFormat(lang: Lang) {
  const group = lang === "fr" ? NBSP : ",";
  const decimalMark = lang === "fr" ? "," : ".";

  function number(value: unknown, decimals = 2): string {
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
    const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, group);
    return `${negative ? "−" : ""}${grouped}${frac ? `${decimalMark}${frac}` : ""}`;
  }

  function money(value: unknown, decimals = 2): string {
    const text = number(value, decimals);
    if (text === "—") return text;
    if (lang === "fr") return `${text}${NBSP}€`;
    return text.startsWith("−") ? `−€${text.slice(1)}` : `€${text}`;
  }

  /** Montant compact pour les KPI : « 1,2 M€ », « 845 k€ » / « €1.2M », « €845k ». */
  function moneyCompact(value: unknown): string {
    const decimal = toDecimal(value);
    if (decimal === null) return "—";
    const abs = decimal.abs();
    const wrap = (scaled: Dec, digits: number, unit: string) =>
      lang === "fr"
        ? `${number(scaled, digits)}${NBSP}${unit}€`
        : `${scaled.isNegative() ? "−" : ""}€${number(scaled.abs(), digits)}${unit}`;
    if (abs.gte(1_000_000)) return wrap(decimal.div(1_000_000), 1, "M");
    if (abs.gte(10_000)) return wrap(decimal.div(1_000), 0, "k");
    return money(decimal, 0);
  }

  function percent(ratio: unknown, decimals = 1): string {
    const decimal = toDecimal(ratio);
    if (decimal === null) return "—";
    return `${number(decimal.times(100), decimals)}${lang === "fr" ? NBSP : ""}%`;
  }

  /** 2026-10-07 → 07/10/2026 (jour/mois/année dans les deux langues). */
  function date(value: IsoDate | null | undefined): string {
    if (!value) return "—";
    const [y, m, d] = value.slice(0, 10).split("-");
    return `${d}/${m}/${y}`;
  }

  /** 2026-10 → « oct. 2026 » / « Oct 2026 » (ou « octobre 2026 » / « October 2026 » avec `long`). */
  function month(value: IsoMonth | IsoDate | null | undefined, long = false): string {
    if (!value) return "—";
    const [y, m] = value.split("-");
    const names = long ? MONTHS[lang].long : MONTHS[lang].short;
    return `${names[Number(m) - 1]} ${y}`;
  }

  /** Nom de mois seul (sans année), par numéro 1-12. */
  function monthName(index: number, long = false): string {
    return (long ? MONTHS[lang].long : MONTHS[lang].short)[index - 1] ?? "—";
  }

  function size(bytes: number): string {
    return bytes < 1024 * 1024
      ? `${number(bytes / 1024, 1)} ${lang === "fr" ? "Ko" : "KB"}`
      : `${number(bytes / 1024 / 1024, 1)} ${lang === "fr" ? "Mo" : "MB"}`;
  }

  return { lang, number, money, moneyCompact, percent, date, month, monthName, size };
}

export type Format = ReturnType<typeof makeFormat>;

const FR = makeFormat("fr");

export const frNumber = FR.number;
export const frMoney = FR.money;
export const frMoneyCompact = FR.moneyCompact;
export const frPercent = FR.percent;
export const frDate = FR.date;
export const frMonth = FR.month;
export const frSize = FR.size;

/** Pluriel français simple (anciens appels) : préférer les messages ICU `{count, plural, …}`. */
export function plural(count: number, word: string, pluralWord = `${word}s`): string {
  return `${frNumber(count, 0)} ${count > 1 ? pluralWord : word}`;
}
