import type { IsoDate, IsoMonth } from "@/lib/core/dates";
import { type Dec, toDecimal } from "@/lib/core/money";
import { cleanText, norm } from "@/lib/core/text";

/**
 * Lecture tolérante des lignes PRÉVISIONNELLES de `Fact_Revenue` (Source ≠ Pennylane / Legacy).
 * Sans accès au modèle réel, tout est lu de façon défensive : noms de colonnes insensibles à la casse,
 * colonnes facultatives absentes tolérées, nombres et périodes de formats variés (le modèle stocke
 * parfois `MRR` et `Period` en texte).
 */

/** Ligne prévisionnelle normalisée (montants en chaînes décimales). */
export type FactForecastLine = {
  source: string | null;
  transType: string | null;
  scenario: string | null;
  /** Valeur brute de la colonne Period. */
  period: string | null;
  /** Mois lu dans Period (nul si illisible). */
  periodMonth: IsoMonth | null;
  endCustomer: string | null;
  billableCustomer: string | null;
  shortCode: string | null;
  longCode: string | null;
  project: string | null;
  revenueCategory: string | null;
  revenueSubCategory: string | null;
  dealStatus: string | null;
  salesStatus: string | null;
  /** Colonne MRR convertie (nul si la colonne est absente, vide ou illisible). */
  mrr: string | null;
  /** Colonne Revenue MTD convertie (nul si absente, vide ou illisible) : source des Professional Services. */
  revenueMtd?: string | null;
  baseAmountExVat: string | null;
  invoiceDate: IsoDate | null;
  periodStartDate: IsoDate | null;
  periodEndDate: IsoDate | null;
};

/** Colonne Power BI → champ ; les clés sont comparées sans casse ni ponctuation. */
export const FORECAST_COLUMNS: Record<string, keyof FactForecastLine> = {
  source: "source",
  transtype: "transType",
  scenario: "scenario",
  period: "period",
  endcustomer: "endCustomer",
  billablecustomer: "billableCustomer",
  shortcode: "shortCode",
  longcode: "longCode",
  project: "project",
  revenuecategory: "revenueCategory",
  revenuesubcategory: "revenueSubCategory",
  dealstatus: "dealStatus",
  salesstatus: "salesStatus",
  mrr: "mrr",
  revenuemtd: "revenueMtd",
  baseamountexvat: "baseAmountExVat",
  invoicedate: "invoiceDate",
  periodstartdate: "periodStartDate",
  periodenddate: "periodEndDate",
};

/** Colonnes dont l'absence est signalée (l'extraction continue sans elles). */
export const OPTIONAL_COLUMNS = [
  "mrr",
  "revenuemtd",
  "endcustomer",
  "billablecustomer",
  "revenuesubcategory",
  "revenuecategory",
  "project",
] as const;

const columnKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Renomme les colonnes d'une ligne DAX vers les champs de `FactForecastLine` (casse ignorée). */
export function normalizeColumns(
  row: Record<string, unknown>,
): Partial<Record<keyof FactForecastLine, unknown>> {
  const out: Partial<Record<keyof FactForecastLine, unknown>> = {};
  for (const [name, value] of Object.entries(row)) {
    const field = FORECAST_COLUMNS[columnKey(name)];
    if (field && !(field in out)) out[field] = value;
  }
  return out;
}

/** Colonnes facultatives absentes d'une ligne (pour l'avertissement d'extraction). */
export function missingColumns(row: Record<string, unknown>): string[] {
  const present = new Set(Object.keys(row).map(columnKey));
  return OPTIONAL_COLUMNS.filter((c) => !present.has(c));
}

/** Comme DAX `VALUE` : nombre ou texte numérique (espaces, virgule décimale, €, parenthèses) ; `null` sinon. */
export function parseLooseNumber(raw: unknown): Dec | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? toDecimal(raw) : null;
  let text = String(raw).trim();
  if (text === "" || /^(null|nan|n\/a|-|—)$/i.test(text)) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/[\s  €$£]|eur\b/gi, "");
  if (text.includes(",") && text.includes(".")) {
    text =
      text.lastIndexOf(",") > text.lastIndexOf(".")
        ? text.replaceAll(".", "").replace(",", ".")
        : text.replaceAll(",", "");
  } else if (text.includes(",")) {
    text = text.replace(",", ".");
  }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return null;
  const value = toDecimal(text);
  return value === null ? null : negative ? value.neg() : value;
}

const FR_MONTHS: Record<string, number> = {
  janv: 1,
  janvier: 1,
  jan: 1,
  january: 1,
  fevr: 2,
  fev: 2,
  fevrier: 2,
  feb: 2,
  february: 2,
  mars: 3,
  mar: 3,
  march: 3,
  avr: 4,
  avril: 4,
  apr: 4,
  april: 4,
  mai: 5,
  may: 5,
  juin: 6,
  jun: 6,
  june: 6,
  juil: 7,
  juillet: 7,
  jul: 7,
  july: 7,
  aout: 8,
  aug: 8,
  august: 8,
  sept: 9,
  sep: 9,
  septembre: 9,
  september: 9,
  oct: 10,
  octobre: 10,
  october: 10,
  nov: 11,
  novembre: 11,
  november: 11,
  dec: 12,
  decembre: 12,
  december: 12,
};

const pad2 = (n: number) => String(n).padStart(2, "0");

function monthIf(year: number, month: number): IsoMonth | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return null;
  if (year < 1990 || year > 2100) return null;
  return `${year}-${pad2(month)}`;
}

/** Jour sériel Excel (1900) → mois ; 25569 = 1970-01-01. */
function fromExcelSerial(serial: number): IsoMonth | null {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return null;
  const date = new Date(Math.round((serial - 25569) * 86400) * 1000);
  return monthIf(date.getUTCFullYear(), date.getUTCMonth() + 1);
}

export type PeriodResult = { month: IsoMonth | null; error?: string };

/**
 * Mois d'une colonne Period : date ISO (avec ou sans heure), `AAAA-MM`, `AAAAMM`, `AAAAMMJJ`,
 * jour sériel Excel, `mm/aaaa`, `jj/mm/aaaa`, `mmm-aa` (« janv.-26 », « Jan-26 », « sept 2026 »).
 */
export function parsePeriodMonth(raw: unknown): PeriodResult {
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
    return { month: null };
  }
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime())
      ? { month: null, error: "date invalide" }
      : { month: monthIf(raw.getUTCFullYear(), raw.getUTCMonth() + 1) };
  }
  if (typeof raw === "number") {
    const asSerial = fromExcelSerial(raw);
    if (asSerial) return { month: asSerial };
    const asText = String(Math.trunc(raw));
    if (/^\d{6}$/.test(asText)) {
      const month = monthIf(Number(asText.slice(0, 4)), Number(asText.slice(4)));
      if (month) return { month };
    }
    return { month: null, error: `période illisible : ${raw}` };
  }
  const text = String(raw).trim();
  // Formats numériques, essayés dans l'ordre : [expression, (match) => [année, mois]].
  const patterns: [RegExp, (m: RegExpExecArray) => [number, number]][] = [
    [
      /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/,
      (m) => [Number(m[1]), Number(m[2])],
    ],
    [/^(\d{4})\/(\d{1,2})(?:\/\d{1,2})?$/, (m) => [Number(m[1]), Number(m[2])]],
    [/^(\d{4})(\d{2})(\d{2})?$/, (m) => [Number(m[1]), Number(m[2])]],
    [/^(\d{1,2})[/.-](\d{4})$/, (m) => [Number(m[2]), Number(m[1])]],
    [/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/, (m) => [Number(m[3]), Number(m[2])]],
  ];
  for (const [pattern, pick] of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const [year, monthNumber] = pick(match);
    const month = monthIf(year, monthNumber);
    if (month) return { month };
  }
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const month = fromExcelSerial(Number(text));
    if (month) return { month };
  }
  const word = /^([A-Za-zÀ-ÿ]+)\.?[\s\-/.]*(\d{2}|\d{4})$/.exec(text);
  if (word) {
    const number = FR_MONTHS[norm(word[1]).replace(/\s/g, "")];
    const year = word[2].length === 2 ? 2000 + Number(word[2]) : Number(word[2]);
    const month = number ? monthIf(year, number) : null;
    if (month) return { month };
  }
  return { month: null, error: `période illisible : ${JSON.stringify(text)}` };
}

function isoDate(raw: unknown): IsoDate | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
  const text = String(raw).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const fr = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (fr) return `${fr[3]}-${pad2(Number(fr[2]))}-${pad2(Number(fr[1]))}`;
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const date = new Date(Math.round((Number(text) - 25569) * 86400) * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
  }
  return null;
}

export type ForecastRowResult = { line: FactForecastLine; periodError?: string; mrrError?: boolean };

/** Ligne DAX brute → ligne normalisée (jamais d'exception : les anomalies sont renvoyées). */
export function toForecastLine(row: Record<string, unknown>): ForecastRowResult {
  const v = normalizeColumns(row);
  const period = parsePeriodMonth(v.period);
  const rawMrr = v.mrr;
  const mrr = parseLooseNumber(rawMrr);
  const revenueMtd = parseLooseNumber(v.revenueMtd);
  const base = parseLooseNumber(v.baseAmountExVat);
  const text = (x: unknown) => cleanText(x);
  const line: FactForecastLine = {
    source: text(v.source),
    transType: text(v.transType),
    scenario: text(v.scenario),
    period: v.period === null || v.period === undefined ? null : String(v.period),
    periodMonth: period.month,
    endCustomer: text(v.endCustomer),
    billableCustomer: text(v.billableCustomer),
    shortCode: text(v.shortCode),
    longCode: text(v.longCode),
    project: text(v.project),
    revenueCategory: text(v.revenueCategory),
    revenueSubCategory: text(v.revenueSubCategory),
    dealStatus: text(v.dealStatus),
    salesStatus: text(v.salesStatus),
    mrr: mrr === null ? null : mrr.toFixed(2),
    revenueMtd: revenueMtd === null ? null : revenueMtd.toFixed(2),
    baseAmountExVat: base === null ? null : base.toFixed(2),
    invoiceDate: isoDate(v.invoiceDate),
    periodStartDate: isoDate(v.periodStartDate),
    periodEndDate: isoDate(v.periodEndDate),
  };
  const mrrError =
    rawMrr !== null && rawMrr !== undefined && String(rawMrr).trim() !== "" && mrr === null
      ? true
      : undefined;
  return { line, periodError: period.error, mrrError };
}
