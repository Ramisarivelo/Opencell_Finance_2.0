import Decimal from "decimal.js";
import type { IsoMonth } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { type Lang, mrrT } from "../i18n";

/**
 * Contrats de données du MRR (port de `mrr_input/schema.py`).
 *
 * Montants : Decimal arrondi au centime (demi loin de zéro), comme `decimal_amount`.
 * Mois : `YYYY-MM`. TVA : 0 ou 20 points, `null` si inconnue (distincte de zéro).
 */

export const FREQUENCIES = ["Monthly", "Quarterly", "Semi-annual", "Annual"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  Monthly: "Mensuelle",
  Quarterly: "Trimestrielle",
  "Semi-annual": "Semestrielle",
  Annual: "Annuelle",
};

/** Nombre de mois couverts par une facture de chaque périodicité. */
export const FREQUENCY_MONTHS: Record<Frequency, number> = {
  Monthly: 1,
  Quarterly: 3,
  "Semi-annual": 6,
  Annual: 12,
};

/**
 * Mouvements du pont MRR (règle DAX du modèle Power BI, au niveau code projet × scénario) :
 * voir `codes.ts`. Reactivation = reprise après l'année de création du code.
 */
export const MOVEMENT_TYPES = ["New", "Reactivation", "Upsell", "Downsell", "Churn"] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

/** Mouvements de l'ancienne règle par série (conservés pour `calculate.ts` / `operations.ts`, hors module). */
export const LEGACY_MOVEMENT_TYPES = ["New", "Upsell", "Downsell", "Churn"] as const;
export type LegacyMovementType = (typeof LEGACY_MOVEMENT_TYPES)[number];

export const MOVEMENT_LABELS: Record<MovementType, string> = {
  New: "New",
  Reactivation: "Reactivation",
  Upsell: "Upsell",
  Downsell: "Downsell",
  Churn: "Churn",
};

/** Signe attendu à la saisie : New, Reactivation et Upsell positifs, Downsell et Churn négatifs. */
export function movementSign(type: MovementType): 1 | -1 {
  return type === "Downsell" || type === "Churn" ? -1 : 1;
}

export function isFrequency(value: unknown): value is Frequency {
  return typeof value === "string" && (FREQUENCIES as readonly string[]).includes(value);
}

const FREQUENCY_ALIASES: Record<string, Frequency> = {
  monthly: "Monthly",
  mensuel: "Monthly",
  mensuelle: "Monthly",
  month: "Monthly",
  quarterly: "Quarterly",
  trimestriel: "Quarterly",
  trimestrielle: "Quarterly",
  "semi annual": "Semi-annual",
  "semi annually": "Semi-annual",
  semiannual: "Semi-annual",
  semestriel: "Semi-annual",
  semestrielle: "Semi-annual",
  annual: "Annual",
  annually: "Annual",
  yearly: "Annual",
  annuel: "Annual",
  annuelle: "Annual",
};

/** Périodicité canonique depuis un libellé importé (« Semi annual », « Mensuelle »…), sinon `null`. */
export function normalizeFrequency(value: unknown): Frequency | null {
  if (isFrequency(value)) return value;
  return FREQUENCY_ALIASES[norm(value)] ?? null;
}

const CENT_PLACES = 2;

/**
 * Port de `decimal_amount` : « 1 234,56 », « 1.234,56 », « 1234.56 » → Decimal au centime.
 * `null` si vide (ou erreur si `allowNone` est faux) ; lève si illisible ou non fini.
 */
export function parseAmount(
  value: unknown,
  { allowNone = true, lang = "fr" }: { allowNone?: boolean; lang?: Lang } = {},
): Dec | null {
  const t = mrrT(lang);
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
    if (allowNone) return null;
    throw new Error(t("engine.schema.amountRequired"));
  }
  if (typeof value === "boolean") throw new Error(t("engine.schema.amountFinite"));
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error(t("engine.schema.amountFinite"));
  let amount: Dec;
  if (value instanceof D || Decimal.isDecimal(value)) {
    amount = new D((value as Decimal).toString());
  } else {
    let text = String(value).trim().replace(/ /g, "").replace(/ /g, "").replace(/ /g, "");
    if (text.includes(",") && text.includes(".") && text.lastIndexOf(",") > text.lastIndexOf(".")) {
      text = text.replaceAll(".", "").replace(",", ".");
    } else {
      text = text.replaceAll(",", ".");
    }
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text) && !/^[+-]?(inf|infinity|nan)$/i.test(text)) {
      throw new Error(t("engine.schema.amountInvalid", { value: String(value) }));
    }
    try {
      amount = new D(text);
    } catch {
      throw new Error(t("engine.schema.amountInvalid", { value: String(value) }));
    }
  }
  if (!amount.isFinite()) throw new Error(t("engine.schema.amountFinite"));
  return amount.toDecimalPlaces(CENT_PLACES, Decimal.ROUND_HALF_UP);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function validMonth(year: number, month: number): IsoMonth | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < 1900)
    return null;
  return `${year}-${pad2(month)}`;
}

/** Port de `normalize_period` : Date, « 2026-01 », « 2026-01-15 », « 01/2026 », « 01-2026 », « 15/01/2026 ». */
export function normalizePeriod(value: unknown, lang: Lang = "fr"): IsoMonth {
  const t = mrrT(lang);
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(t("engine.schema.monthInvalidDate"));
    return `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}`;
  }
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
    throw new Error(t("engine.schema.monthRequired"));
  }
  const text = String(value).trim();
  const patterns: [RegExp, (m: RegExpExecArray) => IsoMonth | null][] = [
    [/^(\d{4})-(\d{1,2})$/, (m) => validMonth(Number(m[1]), Number(m[2]))],
    [/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ][\d:.]+Z?)?$/, (m) => validMonth(Number(m[1]), Number(m[2]))],
    [/^(\d{1,2})\/(\d{4})$/, (m) => validMonth(Number(m[2]), Number(m[1]))],
    [/^(\d{1,2})-(\d{4})$/, (m) => validMonth(Number(m[2]), Number(m[1]))],
    [
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/,
      (m) => (Number(m[1]) <= 31 ? validMonth(Number(m[3]), Number(m[2])) : null),
    ],
  ];
  for (const [pattern, build] of patterns) {
    const match = pattern.exec(text);
    if (match) {
      const month = build(match);
      if (month) return month;
    }
  }
  throw new Error(t("engine.schema.monthInvalid", { value: JSON.stringify(value) }));
}

/** Port de `normalize_vat` : taux en points (0 ou 20) ; absence historique distincte de zéro. */
export function normalizeVat(value: unknown, lang: Lang = "fr"): Dec | null {
  const VAT_ERROR = mrrT(lang)("engine.schema.vat");
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isNaN(value)) return null;
  const text = String(value).trim();
  if (text === "" || text === "<NA>") return null;
  if (typeof value === "boolean") throw new Error(VAT_ERROR);
  let rate: Dec;
  try {
    rate = new D(text.replace(",", "."));
  } catch {
    throw new Error(VAT_ERROR);
  }
  if (!rate.isFinite() || !(rate.eq(0) || rate.eq(20))) throw new Error(VAT_ERROR);
  return rate;
}

/** TVA sous forme de chaîne stable « 0 » / « 20 » ou `null`. */
export function vatString(value: unknown, lang: Lang = "fr"): "0" | "20" | null {
  const rate = normalizeVat(value, lang);
  if (rate === null) return null;
  return rate.eq(0) ? "0" : "20";
}

/** Somme exacte d'une liste de Decimal. */
export function sumDec(values: Iterable<Dec>): Dec {
  let total = ZERO;
  for (const value of values) total = total.plus(value);
  return total;
}

/** Arrondi au centime (équivalent de `quantize(CENT)` avec ROUND_HALF_UP). */
export function q(value: Dec): Dec {
  return value.toDecimalPlaces(CENT_PLACES, Decimal.ROUND_HALF_UP);
}

export function decOf(value: string | null | undefined): Dec {
  return value === null || value === undefined || value === "" ? ZERO : new D(value);
}
