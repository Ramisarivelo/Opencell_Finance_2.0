import { daysInMonth, diffDays, type IsoDate, makeDate } from "@/lib/core/dates";
import { pythonRound } from "@/modules/cutoff/core/parsing";
import { isMapping, isNoneOrEmpty, type JsonObject, pyStr, truthy } from "./py";

/**
 * Parsing ligne par ligne des périodes PCA (port de `pca_period_parser.py`).
 *
 * Trois sources de période, par ordre de priorité : `imputation_dates` de la
 * ligne, le libellé de ligne, puis la périodicité explicite de l'abonnement
 * (`billing_recurring_rule`) lorsque la ligne ne porte aucune période
 * lisible. Une période absente, incomplète ou invalide est mise en
 * quarantaine : aucune ligne n'est classée silencieusement, et aucune période
 * n'est déduite du montant, du total ou de la date d'émission.
 */

export const MONTHS: Readonly<Record<string, number>> = {
  janvier: 1,
  jan: 1,
  january: 1,
  januar: 1,
  fevrier: 2,
  février: 2,
  fev: 2,
  févr: 2,
  february: 2,
  feb: 2,
  mars: 3,
  mar: 3,
  march: 3,
  avril: 4,
  avr: 4,
  april: 4,
  apr: 4,
  mai: 5,
  may: 5,
  juin: 6,
  jun: 6,
  june: 6,
  juillet: 7,
  juil: 7,
  jul: 7,
  july: 7,
  aout: 8,
  août: 8,
  aug: 8,
  august: 8,
  septembre: 9,
  sept: 9,
  sep: 9,
  september: 9,
  octobre: 10,
  oct: 10,
  october: 10,
  novembre: 11,
  nov: 11,
  november: 11,
  decembre: 12,
  décembre: 12,
  dec: 12,
  déc: 12,
  december: 12,
};

/** Durée moyenne d'un mois grégorien (365,25 / 12) : constante calendaire. */
export const MEAN_MONTH_DAYS = 365.25 / 12;

export const DEFAULT_LABEL_FIELDS = [
  "invoicelines_detailslabel",
  "invoice_lines_detailslabel",
  "details_label",
  "label",
  "description",
] as const;

export type Periodicity = "monthly" | "quarterly" | "semiannual" | "annual" | "custom";

/** Périodicité d'abonnement Pennylane → catégorie PCA ; le reste n'est jamais forcé. */
export const RULE_PERIODICITIES: Readonly<Record<string, Periodicity>> = {
  "monthly|1": "monthly",
  "monthly|3": "quarterly",
  "monthly|6": "semiannual",
  "monthly|12": "annual",
  "quarterly|1": "quarterly",
  "semiannual|1": "semiannual",
  "yearly|1": "annual",
  "annual|1": "annual",
};

export type ParsedPcaPeriod = {
  rawLabel: string;
  periodText: string;
  status: "recognized" | "quarantine";
  classification: Periodicity | null;
  startDate: IsoDate | null;
  endDate: IsoDate | null;
  durationDays: number | null;
  reason: string;
};

function period(
  rawLabel: string,
  periodText: string,
  status: ParsedPcaPeriod["status"],
  classification: Periodicity | null,
  startDate: IsoDate | null,
  endDate: IsoDate | null,
  durationDays: number | null,
  reason = "",
): ParsedPcaPeriod {
  return { rawLabel, periodText, status, classification, startDate, endDate, durationDays, reason };
}

/** Repli ASCII en minuscules (accents supprimés). */
function fold(value: string): string {
  return (
    value
      .normalize("NFKD")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: parité avec la translittération ASCII du parseur Python.
      .replace(/[^\x00-\x7f]/g, "")
      .toLowerCase()
  );
}

const FOLDED_MONTHS: Record<string, number> = {};
for (const [name, month] of Object.entries(MONTHS)) FOLDED_MONTHS[fold(name)] ??= month;

function validDate(year: number, month: number, day: number): IsoDate | null {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return makeDate(year, month, day);
}

function parseDay(value: string): IsoDate | null {
  const text = value.trim();
  let match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  if (match) return validDate(Number(match[3]), Number(match[2]), Number(match[1]));
  match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(text);
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  return null;
}

function inclusiveDays(start: IsoDate, end: IsoDate): number {
  return diffDays(start, end) + 1;
}

/**
 * Mois couverts : aux bornes calendaires pour une période du 1er au dernier
 * jour, sinon durée inclusive rapportée au mois moyen (arrondi Python).
 */
function monthsBetween(start: IsoDate, end: IsoDate): number {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  if (sy === ey && sm === em) return 1;
  if (sd === 1 && ed === daysInMonth(ey, em)) return (ey - sy) * 12 + em - sm + 1;
  return Math.max(1, pythonRound(inclusiveDays(start, end) / MEAN_MONTH_DAYS));
}

function classification(start: IsoDate, end: IsoDate): Periodicity {
  const months = monthsBetween(start, end);
  return (
    ({ 1: "monthly", 3: "quarterly", 6: "semiannual", 12: "annual" } as Record<number, Periodicity>)[
      months
    ] ?? "custom"
  );
}

function periodReason(prefix: string, start: IsoDate, end: IsoDate): string {
  return `${prefix} (${monthsBetween(start, end)} mois)`;
}

/** Parse le texte de période placé après `|` (mois seul = mensuel, même sans année). */
export function parsePcaPeriod(label: unknown): ParsedPcaPeriod {
  const raw = label === null || label === undefined ? "" : pyStr(label).trim();
  const pipe = raw.indexOf("|");
  const text = pipe >= 0 ? raw.slice(pipe + 1).trim() : raw;
  if (!text) return period(raw, text, "quarantine", null, null, null, null, "libellé vide");
  const normalized = fold(text).replace(/^[ .]+|[ .]+$/g, "");
  const monthMatch = /^([a-zA-ZÀ-ÿ]+)(?:\s+(\d{4}))?$/.exec(normalized);
  if (monthMatch && monthMatch[1] in FOLDED_MONTHS) {
    const month = FOLDED_MONTHS[monthMatch[1]];
    const year = monthMatch[2] ? Number(monthMatch[2]) : null;
    let start: IsoDate | null = null;
    let end: IsoDate | null = null;
    if (year && month) {
      start = makeDate(year, month, 1);
      end = makeDate(year, month, daysInMonth(year, month));
    }
    return period(
      raw,
      text,
      "recognized",
      "monthly",
      start,
      end,
      start && end ? inclusiveDays(start, end) : null,
      "mois simple",
    );
  }
  // Accepte « du 01/07/2026 au 31/12/2026 » et les séparateurs usuels.
  const tokens = text.match(/\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{4}[/-]\d{1,2}[/-]\d{1,2}/g) ?? [];
  if (tokens.length !== 2) {
    return period(raw, text, "quarantine", null, null, null, null, "aucun intervalle de deux dates complet");
  }
  const start = parseDay(tokens[0]);
  const end = parseDay(tokens[1]);
  if (start === null || end === null) {
    return period(raw, text, "quarantine", null, start, end, null, "date invalide");
  }
  if (end < start) {
    return period(raw, text, "quarantine", null, start, end, null, "date de fin antérieure au début");
  }
  return period(
    raw,
    text,
    "recognized",
    classification(start, end),
    start,
    end,
    inclusiveDays(start, end),
    periodReason("intervalle de dates", start, end),
  );
}

function imputationPeriod(row: JsonObject): ParsedPcaPeriod | null {
  const value = row.imputation_dates;
  if (isNoneOrEmpty(value)) return null;
  if (!isMapping(value)) {
    const text = pyStr(value);
    return period(text, text, "quarantine", null, null, null, null, "dates d'imputation invalides");
  }
  const startRaw = (truthy(value.start_date) ? pyStr(value.start_date) : "").trim();
  const endRaw = (truthy(value.end_date) ? pyStr(value.end_date) : "").trim();
  const text = `${startRaw} - ${endRaw}`.replace(/^[ -]+|[ -]+$/g, "");
  const start = parseDay(startRaw);
  const end = parseDay(endRaw);
  if (start === null || end === null) {
    return period(text, text, "quarantine", null, start, end, null, "dates d'imputation incomplètes");
  }
  if (end < start) {
    return period(
      text,
      text,
      "quarantine",
      null,
      start,
      end,
      null,
      "date de fin d'imputation antérieure au début",
    );
  }
  return period(
    text,
    text,
    "recognized",
    classification(start, end),
    start,
    end,
    inclusiveDays(start, end),
    periodReason("dates d'imputation", start, end),
  );
}

/** `int(value)` Python, `null` si impossible. */
function pyInt(value: unknown): number | null {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value === "string" && /^\s*[+-]?\d+\s*$/.test(value)) return Number.parseInt(value, 10);
  return null;
}

/** Règle récurrente Pennylane → périodicité PCA ; `null` = hors catégories validées. */
export function rulePeriodicity(rule: unknown): Periodicity | null {
  if (!isMapping(rule)) return null;
  const kind = fold((truthy(rule.rule_type) ? pyStr(rule.rule_type) : "").trim());
  if (!kind) return null;
  const interval = pyInt(truthy(rule.interval) ? rule.interval : 1);
  if (interval === null) return null;
  return RULE_PERIODICITIES[`${kind}|${interval}`] ?? null;
}

function rulePeriod(row: JsonObject): ParsedPcaPeriod | null {
  const rule = row.billing_recurring_rule;
  if (!isMapping(rule)) return null;
  const interval = truthy(rule.interval) ? rule.interval : 1;
  const text = `${pyStr(rule.rule_type)} × ${pyStr(interval)}`;
  const periodicity = rulePeriodicity(rule);
  if (periodicity === "monthly") {
    // Une facturation mensuelle n'a pas besoin de dates pour être exclue.
    return period(
      text,
      text,
      "recognized",
      "monthly",
      null,
      null,
      null,
      "règle d'abonnement mensuel Pennylane",
    );
  }
  if (periodicity === null) {
    return period(
      text,
      text,
      "quarantine",
      null,
      null,
      null,
      null,
      "périodicité d'abonnement hors catégories validées",
    );
  }
  // Sans dates de service, une périodicité non mensuelle n'est pas calculable.
  return period(
    text,
    text,
    "quarantine",
    periodicity,
    null,
    null,
    null,
    "périodicité d'abonnement sans dates de service",
  );
}

function labelPeriod(row: JsonObject, fields: readonly string[]): [ParsedPcaPeriod, string] {
  for (const field of fields) {
    const value = row[field];
    if (!isNoneOrEmpty(value)) return [parsePcaPeriod(value), field];
  }
  return [parsePcaPeriod(""), ""];
}

export type PcaParsedFields = {
  PCA_Period_Text: string;
  PCA_Period_Status: ParsedPcaPeriod["status"];
  PCA_Periodicity: Periodicity | null;
  PCA_Date_Debut: IsoDate | null;
  PCA_Date_Fin: IsoDate | null;
  PCA_Period_Days: number | null;
  PCA_Period_Reason: string;
  PCA_Period_Source: string;
  PCA_Period_Conflict: string;
};

/** Ajoute le résultat du parsing à une ligne sans perdre les champs bruts. */
export function parsePcaLine(
  row: JsonObject,
  labelFields: readonly string[] = DEFAULT_LABEL_FIELDS,
): JsonObject & PcaParsedFields {
  const [fromLabel, labelSource] = labelPeriod(row, labelFields);
  const imputation = imputationPeriod(row);
  const rule = rulePeriod(row);

  let parsed: ParsedPcaPeriod;
  let source: string;
  if (imputation !== null) {
    parsed = imputation;
    source = "imputation_dates";
  } else {
    parsed = fromLabel;
    source = labelSource;
    if (parsed.status !== "recognized" && rule !== null) {
      if (rule.status === "recognized") {
        parsed = rule;
      } else {
        parsed = { ...parsed, reason: `${parsed.reason} ; ${rule.reason}` };
      }
      source = "billing_recurring_rule";
    }
  }

  let conflict = "";
  if (
    rule !== null &&
    rule.status === "recognized" &&
    parsed.status === "recognized" &&
    (rule.classification === "monthly") !== (parsed.classification === "monthly")
  ) {
    conflict = `période de ligne « ${parsed.classification} » contre abonnement « ${rule.classification} »`;
  }

  return {
    ...row,
    PCA_Period_Text: parsed.periodText,
    PCA_Period_Status: parsed.status,
    PCA_Periodicity: parsed.classification,
    PCA_Date_Debut: parsed.startDate,
    PCA_Date_Fin: parsed.endDate,
    PCA_Period_Days: parsed.durationDays,
    PCA_Period_Reason: parsed.reason,
    PCA_Period_Source: source,
    PCA_Period_Conflict: conflict,
  };
}

export function parsePcaLines(rows: JsonObject[], labelFields?: readonly string[]): JsonObject[] {
  return rows.map((row) => parsePcaLine(row, labelFields));
}
