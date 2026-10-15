import type { Recap, RecapScenario } from "@/lib/contracts/billing-source";
import { type IsoDate, makeDate, parts } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { aliasTable, type ScenarioAlias, scenarioFor } from "../scenarios";
import { clean, issue, label, type ReaderIssue, readDate, readNumber } from "./common";
import type { SheetGrid, WorkbookGrid } from "./grid";

/**
 * Feuille Summary / Recap (facultative) et déduction du mois de clôture
 * (port de `read_recap`, `closing_month_from_summary`, `closing_month_from_name`).
 */

const RECAP_METRICS: Record<string, string> = {
  "net mrr": "Net MRR",
  "carry over": "Carry-over",
  churn: "Churn",
  downsell: "Downsell",
  upsell: "Upsell",
  new: "New",
  revenue: "Revenue",
  licensing: "Licensing",
  services: "Services",
  "professional services": "Professional services",
  software: "Software",
};

/** En-tête de période du Recap → clé stable (YTD / FY26 / FY27). */
export function recapPeriodKey(value: unknown): string | null {
  const text = label(value);
  if (!text.startsWith("fy")) return null;
  if (text.includes("ytd")) return "ytd";
  if (text.startsWith("fy26") && text.endsWith("f")) return "fy26";
  if (text.startsWith("fy27")) return "fy27";
  return null;
}

/** Exercice d'un en-tête « FY26 YTD » → 2026. */
export function fiscalYear(value: unknown): number | null {
  const match = /^fy\s*(\d{2})(?!\d)/.exec(label(value));
  return match ? 2000 + Number(match[1]) : null;
}

type Section = RecapScenario & { columns: Record<string, number> };

function readRecapSheet(sheet: SheetGrid, table: Map<string, string>): Record<string, Section> {
  const scenarios: Record<string, Section> = {};
  let scenario: string | null = null;
  for (let row = 1; row <= sheet.maxRow; row++) {
    const title = sheet.cell(row, 2).value;
    const key = typeof title === "string" ? scenarioFor(title, table) : null;
    if (key !== null && !(key in scenarios)) {
      scenario = key;
      const section: Section = { name: clean(title), periods: {}, metrics: {}, closing: null, columns: {} };
      scenarios[key] = section;
      for (let col = 1; col <= sheet.maxCol; col++) {
        const value = sheet.cell(row, col).value;
        const period = recapPeriodKey(value);
        if (period && !(period in section.periods)) {
          section.periods[period] = { label: clean(value), fiscalYear: fiscalYear(value) };
          section.columns[period] = col;
        }
      }
      continue;
    }
    if (scenario === null) continue;
    const section = scenarios[scenario];
    if (section.closing === null) {
      for (let col = 1; col <= sheet.maxCol; col++) {
        const date = readDate(sheet.cell(row, col).value);
        if (date !== null) {
          section.closing = date.slice(0, 7);
          break;
        }
      }
    }
    const metric =
      RECAP_METRICS[label(sheet.cell(row, 2).value)] ?? RECAP_METRICS[label(sheet.cell(row, 3).value)];
    if (!metric) continue;
    const values: Record<string, number> = {};
    for (const [period, col] of Object.entries(section.columns)) {
      const number = readNumber(sheet.cell(row, col).value);
      if (number !== null) values[period] = Number(number);
    }
    if (Object.keys(values).length) section.metrics[metric] = values;
  }
  return scenarios;
}

/**
 * Lit la première feuille, hors `exclude` (les feuilles scénario), qui porte des
 * blocs de scénario. Valeurs en k€, telles qu'affichées dans la source.
 */
export function readRecap(
  workbook: WorkbookGrid,
  options: { exclude?: Iterable<string>; aliases?: readonly ScenarioAlias[] } = {},
): Recap {
  const result: Recap = { available: false, scenarios: {}, sheet: null };
  let table: Map<string, string>;
  try {
    table = aliasTable(options.aliases);
  } catch {
    return result;
  }
  const skipped = new Set(options.exclude ?? []);
  for (const name of workbook.sheetNames) {
    if (skipped.has(name)) continue;
    const found = readRecapSheet(workbook.sheet(name), table);
    if (Object.keys(found).length) {
      const scenarios: Record<string, RecapScenario> = {};
      for (const [code, { columns: _columns, ...section }] of Object.entries(found))
        scenarios[code] = section;
      return { available: true, scenarios, sheet: name };
    }
  }
  return result;
}

/** Mois de clôture lu dans le nom du fichier : « 20260831_… » → 2026-08-01. */
export function closingMonthFromName(name: string | null | undefined): IsoDate | null {
  const match = /(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/.exec(String(name ?? ""));
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return makeDate(Number(match[1]), month, 1);
  return null;
}

/**
 * Mois dont le Closing MRR total égale le Net MRR « FY.. YTD » du Summary (k€, tolérance 1 €).
 * `totals` : {scénario: {mois: Closing total}} ; `movements` : {scénario: {mois: {mouvement:
 * cumul de janvier au mois}}} départage les mois au Closing identique. Liste vide = non concluant.
 */
export function closingMonthFromSummary(
  recap: Pick<Recap, "scenarios">,
  totals: Record<string, Record<IsoDate, string | number>>,
  movements?: Record<string, Record<IsoDate, Record<string, string | number>>>,
): { candidates: IsoDate[]; issues: ReaderIssue[] } {
  let candidates: Set<IsoDate> | null = null;
  const issues: ReaderIssue[] = [];
  for (const [code, section] of Object.entries(recap.scenarios ?? {})) {
    const ytd = section.periods?.ytd;
    const net = section.metrics?.["Net MRR"]?.ytd;
    const series = totals[code];
    if (!ytd || net === undefined || net === null || !series || ytd.fiscalYear === null) continue;
    const target = new D(String(net)).times(1000);
    let found = new Set<IsoDate>(
      Object.entries(series)
        .filter(
          ([month, amount]) =>
            parts(month).year === ytd.fiscalYear && new D(String(amount)).minus(target).abs().lte(1),
        )
        .map(([month]) => month),
    );
    for (const role of ["Churn", "Downsell", "Upsell", "New"]) {
      const expected = section.metrics?.[role]?.ytd;
      const cumulative = movements?.[code];
      if (expected !== undefined && expected !== null && cumulative && Object.keys(cumulative).length) {
        const target2 = new D(String(expected)).times(1000);
        found = new Set(
          [...found].filter((month) => {
            const value = cumulative[month]?.[role];
            return value !== undefined && new D(String(value)).minus(target2).abs().lte(1);
          }),
        );
      }
    }
    candidates =
      candidates === null
        ? found
        : new Set<string>(Array.from<string>(candidates).filter((m) => found.has(m)));
  }
  if (candidates === null) return { candidates: [], issues };
  if (!candidates.size) {
    issues.push(
      issue(
        "SUMMARY_CLOSING_INCONCLUSIVE",
        "Le Net MRR « YTD » du Summary ne correspond au Closing MRR total d'aucun mois (ou les scénarios " +
          "divergent) : mois de clôture non déduit du Summary.",
        { severity: "WARNING" },
      ),
    );
  }
  return { candidates: [...candidates].sort(), issues };
}
