/**
 * Dates calendaires sans fuseau horaire.
 *
 * Une date métier est une chaîne ISO `YYYY-MM-DD` ; un mois est `YYYY-MM`.
 * On évite `Date` pour les calculs (décalages UTC / heure locale) et on passe
 * par des entiers (jours depuis l'époque) quand il faut compter des jours.
 */
export type IsoDate = string; // YYYY-MM-DD
export type IsoMonth = string; // YYYY-MM

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH = /^(\d{4})-(\d{2})$/;

export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== "string") return false;
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function makeDate(year: number, month: number, day: number): IsoDate {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parts(value: IsoDate): { year: number; month: number; day: number } {
  const m = ISO_DATE.exec(value);
  if (!m) throw new Error(`Date invalide : ${value}`);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

/** Jours depuis 1970-01-01 (UTC), pour les écarts en jours. */
export function toEpochDay(value: IsoDate): number {
  const { year, month, day } = parts(value);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function fromEpochDay(days: number): IsoDate {
  const d = new Date(days * 86_400_000);
  return makeDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addDays(value: IsoDate, days: number): IsoDate {
  return fromEpochDay(toEpochDay(value) + days);
}

/** Différence en jours calendaires `b - a`. */
export function diffDays(a: IsoDate, b: IsoDate): number {
  return toEpochDay(b) - toEpochDay(a);
}

export function monthOf(value: IsoDate): IsoMonth {
  return value.slice(0, 7);
}

export function firstDay(month: IsoMonth): IsoDate {
  return `${month}-01`;
}

export function lastDay(month: IsoMonth): IsoDate {
  const m = ISO_MONTH.exec(month);
  if (!m) throw new Error(`Mois invalide : ${month}`);
  return makeDate(Number(m[1]), Number(m[2]), daysInMonth(Number(m[1]), Number(m[2])));
}

/** Équivalent de EOMONTH(date, n) d'Excel. */
export function endOfMonth(value: IsoDate, offsetMonths = 0): IsoDate {
  const { year, month } = parts(value);
  return lastDay(addMonths(makeDate(year, month, 1).slice(0, 7), offsetMonths));
}

export function addMonths(month: IsoMonth, count: number): IsoMonth {
  const m = ISO_MONTH.exec(month);
  if (!m) throw new Error(`Mois invalide : ${month}`);
  const index = Number(m[1]) * 12 + (Number(m[2]) - 1) + count;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Mois de `from` à `to` inclus. */
export function monthRange(from: IsoMonth, to: IsoMonth): IsoMonth[] {
  const out: IsoMonth[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

export function compareDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Date du jour à Paris (les clôtures sont françaises). */
export function todayParis(): IsoDate {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Numéro de série Excel (1900) → date ISO. */
export function fromExcelSerial(serial: number): IsoDate {
  return fromEpochDay(Math.floor(serial) - 25_569);
}

/**
 * Convertit une valeur importée (Date JS d'exceljs, chaîne ISO, JJ/MM/AAAA,
 * numéro de série Excel) en date ISO. `null` si vide ; lève si illisible.
 */
export function toIsoDate(value: unknown): IsoDate | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error("Date invalide.");
    // exceljs renvoie des dates UTC minuit.
    return makeDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (typeof value === "number") return fromExcelSerial(value);
  const text = String(value).trim();
  if (text === "") return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) {
    const result = makeDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (isIsoDate(result)) return result;
  }
  const fr = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (fr) {
    const result = makeDate(Number(fr[3]), Number(fr[2]), Number(fr[1]));
    if (isIsoDate(result)) return result;
  }
  throw new Error(`Date illisible : ${text}`);
}
