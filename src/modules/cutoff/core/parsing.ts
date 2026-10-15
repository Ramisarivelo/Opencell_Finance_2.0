import Decimal from "decimal.js";
import { daysInMonth, fromExcelSerial, type IsoDate, isIsoDate, makeDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";

/**
 * Lecture tolérante des valeurs de cut-off (port de `cutoff/parsing.py` et
 * `cutoff/money.py`). Aucune règle métier ici : seulement la normalisation
 * des saisies et des erreurs explicites pour les valeurs illisibles.
 */

export const MONEY_PLACES = 2;

/**
 * Contexte décimal par défaut de Python (28 chiffres significatifs, arrondi
 * au pair) : les divisions du prorata PCA/CCA et des expressions FNP donnent
 * ainsi exactement les mêmes centimes que l'ancienne application. Les
 * arrondis monétaires restent explicites (demi loin de zéro).
 */
export const PD = Decimal.clone({ precision: 28, rounding: Decimal.ROUND_HALF_EVEN });
const D = PD;

/** Décimal dans le contexte Python (copie). */
export function pd(value: Dec | string | number): Dec {
  return new PD(Decimal.isDecimal(value) ? (value as Dec).toString() : value);
}

export const PD_ZERO = new PD(0);

/** Vide au sens pandas : null, undefined, NaN ou chaîne d'espaces. */
export function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "number") return Number.isNaN(value);
  return typeof value === "string" && value.trim() === "";
}

/** Texte nettoyé (espaces insécables et répétés), "" si vide. */
export function cleanText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" && Number.isNaN(value)) return "";
  const text = String(value).replace(/[  ]/g, " ");
  return text.replace(/\s+/g, " ").trim();
}

function finite(result: Dec, original: unknown, label: string): Dec {
  if (!result.isFinite()) throw new Error(`${label} non fini : ${String(original)}.`);
  return result;
}

function parseDecimalText(text: string): Dec | null {
  // Python `Decimal` accepte « 1_000 », « .5 », « 5. », « 1e3 » ; on refuse le reste.
  const normalized = text.replace(/_/g, "");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(normalized)) {
    if (/^[+-]?(inf|infinity|nan)$/i.test(normalized)) return new D(Number.NaN);
    return null;
  }
  return new D(normalized);
}

/**
 * `cutoff.money.to_decimal` : espaces (normaux, insécables) supprimés,
 * toutes les virgules deviennent des points. `null` si vide ; lève si illisible.
 */
export function toDec(value: unknown): Dec | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") throw new Error("Une valeur booléenne n'est pas un montant valide.");
  if (Decimal.isDecimal(value)) return pd(value as Dec);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return null;
    if (!Number.isFinite(value)) throw new Error(`Valeur numérique non finie : ${value}.`);
    return new D(String(value));
  }
  const text = String(value).trim().replace(/[   ]/g, "").replace(/,/g, ".");
  if (!text) return null;
  const result = parseDecimalText(text);
  if (result === null) throw new Error(`Valeur numérique illisible : ${String(value)}.`);
  return finite(result, value, "Valeur numérique");
}

/** `round_money` : arrondi au centime, demi loin de zéro (ROUND_HALF_UP Python). */
export function roundMoney(value: Dec | string | number): Dec {
  const decimal = Decimal.isDecimal(value) ? pd(value as Dec) : toDec(value);
  if (decimal === null) throw new Error("Un montant est nécessaire pour l'arrondi.");
  return decimal.toDecimalPlaces(MONEY_PLACES, Decimal.ROUND_HALF_UP);
}

/** Décimal → chaîne exacte sans notation scientifique. */
export function decString(value: Dec): string {
  return value.toFixed();
}

/** Montant au centime en chaîne « 1234.50 ». */
export function money2(value: Dec): string {
  return roundMoney(value).toFixed(MONEY_PLACES);
}

/**
 * `parse_amount` : formats français et internationaux (« 127 200,00 »,
 * « 1.234,56 », « 1,234.56 », « 127 200 € »). Lève « Montant invalide ».
 */
export function parseAmount(value: unknown): Dec | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") throw new Error(`Montant invalide : ${String(value)}.`);
  if (Decimal.isDecimal(value)) return pd(value as Dec);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return null;
    if (!Number.isFinite(value)) throw new Error(`Montant non fini : ${value}.`);
    return new D(String(value));
  }
  let text = cleanText(value);
  if (!text) return null;
  text = text.replaceAll("€", "").replaceAll("EUR", "").replaceAll("eur", "");
  text = text.replace(/ /g, "");
  if (!text) return null;
  if (text.includes(",") && text.includes(".")) {
    text =
      text.lastIndexOf(",") > text.lastIndexOf(".")
        ? text.replace(/\./g, "").replace(/,/g, ".")
        : text.replace(/,/g, "");
  } else if (text.includes(",")) {
    text = text.replace(/,/g, ".");
  }
  const result = parseDecimalText(text);
  if (result === null) throw new Error(`Montant invalide : ${String(value)}.`);
  return finite(result, value, "Montant");
}

/** Montant ou `null` si vide / illisible. */
export function amountOrNull(value: unknown): Dec | null {
  try {
    return parseAmount(value);
  } catch {
    return null;
  }
}

function strptimeDay(text: string): IsoDate | null {
  // Équivalents de « %d/%m/%Y », « %d/%m/%y » et « %Y-%m-%d » de Python.
  let match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (match) return checked(Number(match[3]), Number(match[2]), Number(match[1]));
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(text);
  if (match) {
    const short = Number(match[3]);
    return checked(short < 69 ? 2000 + short : 1900 + short, Number(match[2]), Number(match[1]));
  }
  match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (match) return checked(Number(match[1]), Number(match[2]), Number(match[3]));
  return null;
}

function checked(year: number, month: number, day: number): IsoDate | null {
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return makeDate(year, month, day);
}

function excelDate(value: number): IsoDate {
  if (!Number.isFinite(value) || value < 0 || value > 100_000) {
    throw new Error(`Numéro de série Excel invalide : ${value}.`);
  }
  return fromExcelSerial(value);
}

/**
 * `parse_date` : JJ/MM/AAAA, JJ/MM/AA, AAAA-MM-JJ ; nombre = série Excel ;
 * `Date` JS (exceljs) = jour UTC. Aucun format américain implicite.
 */
export function parseDate(value: unknown): IsoDate | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error("Date invalide.");
    return makeDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (typeof value === "boolean") throw new Error(`Date invalide : ${String(value)}.`);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return null;
    return excelDate(value);
  }
  const text = cleanText(value);
  if (!text) return null;
  const parsed = strptimeDay(text);
  if (parsed) return parsed;
  throw new Error(`Date invalide (formats attendus JJ/MM/AAAA, JJ/MM/AA ou AAAA-MM-JJ) : ${String(value)}.`);
}

export function dateOrNull(value: unknown): IsoDate | null {
  try {
    return parseDate(value);
  } catch {
    return null;
  }
}

const LOOSE_MISSING = new Set(["", "non connu", "inconnu", "n/a", "na", "none", "null", "nat", "nan"]);

/**
 * Lecture permissive à la manière de `pd.to_datetime(dayfirst=…)` utilisée par
 * la FAE : ISO avec heure, JJ/MM/AAAA, JJ-MM-AAAA, JJ.MM.AAAA, AAAA/MM/JJ.
 * `missingTokens` traite « Non connu » comme une date absente.
 */
export function parseLooseDate(value: unknown, options: { missingTokens?: boolean } = {}): IsoDate | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return parseDate(value);
  if (typeof value === "number") return Number.isNaN(value) ? null : excelDate(value);
  const text = String(value).trim();
  if (options.missingTokens ? LOOSE_MISSING.has(text.toLowerCase()) : text === "") return null;
  const iso =
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      text,
    );
  if (iso) {
    const result = checked(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (result) return result;
  }
  const dayFirst = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?: \d{1,2}:\d{2}(?::\d{2})?)?$/.exec(text);
  if (dayFirst) {
    let year = Number(dayFirst[3]);
    if (dayFirst[3].length === 2) year += year < 69 ? 2000 : 1900;
    const result = checked(year, Number(dayFirst[2]), Number(dayFirst[1]));
    if (result) return result;
  }
  throw new Error(`Date illisible : ${String(value)}.`);
}

/** `normalize_label` : intitulé normalisé pour le repérage des en-têtes. */
export function normalizeLabel(value: unknown): string {
  let text = cleanText(value).toLowerCase();
  text = text.normalize("NFKD").replace(/\p{M}/gu, "");
  text = text.replaceAll("%", " pct ");
  text = text.replace(/\bn\s*[º°]/g, "n ");
  text = text.replace(/\bno\.?\s+/g, "n ");
  text = text.replace(/[^\p{L}\p{N}_\s]/gu, " ");
  return text.replace(/\s+/g, " ").trim();
}

/** `parse_rate` : « 0,2 », « 20 », « 20 % » → ratio (0.2). */
export function parseRate(value: unknown): Dec | null {
  if (value === null || value === undefined) return null;
  const text = cleanText(value);
  if (!text) return null;
  const percent = text.endsWith("%");
  const raw = (percent ? text.slice(0, -1).trim() : text).replace(/ /g, "").replace(/,/g, ".");
  const rate = parseDecimalText(raw);
  if (rate === null) throw new Error(`Taux de TVA illisible : ${String(value)}.`);
  if (!rate.isFinite()) throw new Error(`Taux de TVA non fini : ${String(value)}.`);
  const ratio = percent || rate.gt(1) ? rate.div(100) : rate;
  if (ratio.lt(0) || ratio.gt(1)) throw new Error(`Taux de TVA hors de 0 à 100 % : ${String(value)}.`);
  return ratio;
}

export type VatRateParse = { kind: "taux"; percentage: Dec } | { kind: "vide" } | { kind: "invalide" };

/** `parse_vat_rate` : pourcentage (20 = 20 %, 0.2 = 20 %). */
export function parseVatRate(value: unknown): VatRateParse {
  if (value === null || value === undefined) return { kind: "vide" };
  if (typeof value === "number" && Number.isNaN(value)) return { kind: "vide" };
  const text = cleanText(value);
  if (!text) return { kind: "vide" };
  const percent = text.endsWith("%");
  const raw = (percent ? text.slice(0, -1).trim() : text).replace(/ /g, "").replace(/,/g, ".");
  const number = parseDecimalText(raw);
  if (number === null || !number.isFinite()) return { kind: "invalide" };
  const percentage = percent || number.gt(1) ? number : number.times(100);
  if (percentage.lt(0) || percentage.gt(100)) return { kind: "invalide" };
  return { kind: "taux", percentage };
}

/** « 20 % » ou « 5,5 % ». */
export function formatVatRate(value: unknown): string {
  const parsed = parseVatRate(value);
  if (parsed.kind !== "taux") return "";
  return `${parsed.percentage.toFixed().replace(".", ",")} %`;
}

export type InvoiceDateParse =
  | { kind: "date"; date: IsoDate }
  | { kind: "fnp" }
  | { kind: "vide" }
  | { kind: "invalide" };

/** `parse_invoice_date` : date de facture CCA ou marqueur métier « FNP ». */
export function parseInvoiceDate(value: unknown): InvoiceDateParse {
  if (value === null || value === undefined) return { kind: "vide" };
  if (typeof value === "boolean") return { kind: "invalide" };
  if (value instanceof Date) return { kind: "date", date: parseDate(value) as IsoDate };
  const text = cleanText(value);
  if (!text) return { kind: "vide" };
  if (text.toLowerCase() === "fnp") return { kind: "fnp" };
  try {
    const date = parseDate(typeof value === "number" ? value : text);
    return date ? { kind: "date", date } : { kind: "vide" };
  } catch {
    return { kind: "invalide" };
  }
}

/** `_account` : « 706.0 » → « 706 » ; texte libre conservé. */
export function accountText(value: unknown): string {
  if (isBlank(value)) return "";
  try {
    const decimal = toDec(value);
    if (decimal?.isInteger()) return decimal.toFixed(0);
  } catch {
    // Compte non numérique : conservé tel quel.
  }
  return cleanText(value);
}

/** Valeur d'une colonne sans tenir compte de la casse (alias successifs). */
export function cell(row: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) if (name in row) return row[name];
  const wanted = new Set(names.map((name) => name.trim().toLowerCase()));
  for (const [key, value] of Object.entries(row)) {
    if (wanted.has(key.trim().toLowerCase())) return value;
  }
  return null;
}

/** Ligne entièrement vide (toutes colonnes). */
export function rowIsEmpty(row: Record<string, unknown>): boolean {
  return Object.values(row).every(isBlank);
}

/** Date ISO valide → texte JJ/MM/AAAA. */
export function frDay(date: IsoDate | null): string {
  if (!date || !isIsoDate(date)) return "";
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y}`;
}

/** Arrondi bancaire de Python `round()` (demi au pair) pour un réel. */
export function pythonRound(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (Math.abs(diff - 0.5) < 1e-12) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(value);
}
