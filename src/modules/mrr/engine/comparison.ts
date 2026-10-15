import type { IsoMonth } from "@/lib/core/dates";
import { type Dec, ZERO } from "@/lib/core/money";
import {
  type CalculatedRow,
  type CalculationIssue,
  calculateMrr,
  identityKey,
  type MrrInputRow,
  type OpeningConvention,
} from "./calculate";

/**
 * Comparaisons entre deux états du MRR (port de `comparison.py` et `impact.py`).
 * Une ligne absente contribue zéro au total ; un montant manquant invalide la
 * comparaison et n'est jamais transformé en zéro.
 */

export const COMPARISON_METRICS = {
  "MRR mensuel": "mrr",
  New: "newMrr",
  Upsell: "upsell",
  Downsell: "downsell",
  Churn: "churn",
} as const;
export type ComparisonMetric = keyof typeof COMPARISON_METRICS;

export type ComparisonDetail = {
  scenario: string;
  month: IsoMonth;
  metric: ComparisonMetric;
  client: string;
  projectCode: string;
  product: string;
  status: "Ajoutée" | "Retirée" | "Modifiée / recalculée";
  previousFrequency: string | null;
  proposedFrequency: string | null;
  previous: Dec;
  proposed: Dec;
  delta: Dec;
};

export type ComparisonSummary = {
  scenario: string;
  month: IsoMonth;
  metric: ComparisonMetric;
  previous: Dec;
  proposed: Dec;
  delta: Dec;
};

function keyOf(row: CalculatedRow): string {
  return JSON.stringify([...identityKey(row), row.period]);
}

function same(a: CalculatedRow, b: CalculatedRow): boolean {
  return (
    a.frequency === b.frequency &&
    (["mrr", "previousMrr", "carryOver", "newMrr", "upsell", "downsell", "churn"] as const).every((f) =>
      a[f].eq(b[f]),
    )
  );
}

export function compareMrr(
  before: MrrInputRow[],
  after: MrrInputRow[],
  { openingConvention = "new_contract" }: { openingConvention?: OpeningConvention } = {},
): { summary: ComparisonSummary[]; detail: ComparisonDetail[]; issues: CalculationIssue[] } {
  const results = [before, after].map((rows) =>
    rows.length ? calculateMrr(rows, { openingConvention }) : null,
  );
  const issues = results.flatMap((result) => (result ? result.issues.filter((issue) => issue.blocking) : []));
  if (issues.length) return { summary: [], detail: [], issues };
  const [oldRows, newRows] = results.map(
    (result) => new Map((result?.rows ?? []).map((row) => [keyOf(row), row] as const)),
  );
  const detail: ComparisonDetail[] = [];
  const keys = [...new Set([...oldRows.keys(), ...newRows.keys()])].sort();
  for (const key of keys) {
    const a = oldRows.get(key);
    const b = newRows.get(key);
    if (a && b && same(a, b)) continue;
    const ref = (b ?? a) as CalculatedRow;
    for (const [metric, field] of Object.entries(COMPARISON_METRICS) as [
      ComparisonMetric,
      keyof CalculatedRow,
    ][]) {
      const previous = a ? (a[field] as Dec) : ZERO;
      const proposed = b ? (b[field] as Dec) : ZERO;
      detail.push({
        scenario: ref.scenario,
        month: ref.period,
        metric,
        client: ref.client,
        projectCode: ref.projectCode,
        product: ref.product,
        status: a === undefined ? "Ajoutée" : b === undefined ? "Retirée" : "Modifiée / recalculée",
        previousFrequency: a?.frequency ?? null,
        proposedFrequency: b?.frequency ?? null,
        previous,
        proposed,
        delta: proposed.minus(previous),
      });
    }
  }
  const groups = new Map<string, ComparisonSummary>();
  for (const row of detail) {
    const key = `${row.scenario}\u0000${row.month}\u0000${row.metric}`;
    const group = groups.get(key) ?? {
      scenario: row.scenario,
      month: row.month,
      metric: row.metric,
      previous: ZERO,
      proposed: ZERO,
      delta: ZERO,
    };
    group.previous = group.previous.plus(row.previous);
    group.proposed = group.proposed.plus(row.proposed);
    group.delta = group.delta.plus(row.delta);
    groups.set(key, group);
  }
  const summary = [...groups.values()].sort((a, b) =>
    `${a.scenario}\u0000${a.month}\u0000${a.metric}` < `${b.scenario}\u0000${b.month}\u0000${b.metric}`
      ? -1
      : 1,
  );
  return { summary, detail, issues: [] };
}

export function comparisonScope(
  detail: ComparisonDetail[],
  scenario: string,
  month: IsoMonth,
  metric?: string,
) {
  return detail.filter(
    (row) =>
      row.scenario === scenario && row.month === month && (metric === undefined || row.metric === metric),
  );
}

// ——— Impact annuel (port de `annual_impact`) ———

export type ImpactIssue = {
  code: string;
  message: string;
  blocking: boolean;
  scenario?: string | null;
  year?: number;
};

export type AnnualImpactRow = {
  scenario: string;
  client: string;
  projectCode: string;
  product: string;
  year: number;
  observedMonths: number;
  fullYear: boolean;
  missingMonths: string;
  status: string;
  decemberBefore: Dec | null;
  decemberAfter: Dec | null;
  decemberDelta: Dec | null;
  arrBefore: Dec | null;
  arrAfter: Dec | null;
  arrDelta: Dec | null;
  monthlyDelta: Dec;
  movements: Record<"New" | "Upsell" | "Downsell" | "Churn", { before: Dec; after: Dec; impact: Dec }>;
};

function calculated(values: MrrInputRow[], convention: OpeningConvention) {
  const result = calculateMrr(values, { openingConvention: convention });
  if (values.length === 0) return { rows: [] as CalculatedRow[], issues: [] as ImpactIssue[] };
  const issues: ImpactIssue[] = result.issues.map((issue) => ({
    code: issue.code,
    message: issue.message,
    blocking: issue.blocking,
    scenario: issue.key?.[0] ?? null,
  }));
  const hard = issues.filter(
    (issue) => issue.blocking && !["MISSING_PERIOD", "MISSING_MRR", "EMPTY_MRR"].includes(issue.code),
  );
  return { rows: result.rows, issues: [...hard, ...issues.filter((issue) => !issue.blocking)] };
}

const IMPACT_FIELDS = { New: "newMrr", Upsell: "upsell", Downsell: "downsell", Churn: "churn" } as const;

/** Compare deux versions par série et année sans remplacer les mois absents par zéro. */
export function annualImpact(
  beforeValues: MrrInputRow[],
  afterValues: MrrInputRow[],
  { openingConvention = "new_contract" }: { openingConvention?: OpeningConvention } = {},
): { rows: AnnualImpactRow[]; issues: ImpactIssue[]; valid: boolean } {
  const before = calculated(beforeValues, openingConvention);
  const after = calculated(afterValues, openingConvention);
  const issues = [...before.issues, ...after.issues];
  if (issues.some((issue) => issue.blocking)) return { rows: [], issues, valid: false };
  const idOf = (row: CalculatedRow) => JSON.stringify(identityKey(row));
  const keys = [...new Set([...before.rows.map(idOf), ...after.rows.map(idOf)])].sort();
  const rows: AnnualImpactRow[] = [];
  for (const key of keys) {
    const beforeSeries = before.rows.filter((row) => idOf(row) === key);
    const afterSeries = after.rows.filter((row) => idOf(row) === key);
    const wholeBefore = beforeSeries.length === 0;
    const wholeAfter = afterSeries.length === 0;
    const [scenario, client, projectCode, product] = JSON.parse(key) as string[];
    const years = [
      ...new Set([...beforeSeries, ...afterSeries].map((row) => Number(row.period.slice(0, 4)))),
    ].sort();
    for (const year of years) {
      const bp = new Map(
        beforeSeries.filter((r) => r.period.startsWith(`${year}-`)).map((r) => [r.period, r]),
      );
      const ap = new Map(
        afterSeries.filter((r) => r.period.startsWith(`${year}-`)).map((r) => [r.period, r]),
      );
      const observed = [...new Set([...bp.keys(), ...ap.keys()])].sort();
      const expected = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
      const missing = expected.filter((month) => !observed.includes(month));
      const common = observed.filter((month) => bp.has(month) && ap.has(month));
      const newSeries = wholeBefore && !wholeAfter;
      const removedSeries = wholeAfter && !wholeBefore;
      let monthlyDelta = common.reduce(
        (acc, month) =>
          acc.plus((ap.get(month) as CalculatedRow).mrr.minus((bp.get(month) as CalculatedRow).mrr)),
        ZERO,
      );
      if (newSeries)
        monthlyDelta = monthlyDelta.plus([...ap.values()].reduce((acc, r) => acc.plus(r.mrr), ZERO));
      else if (removedSeries) {
        monthlyDelta = monthlyDelta.minus([...bp.values()].reduce((acc, r) => acc.plus(r.mrr), ZERO));
      }
      if (missing.length) {
        issues.push({
          code: "PARTIAL_YEAR",
          message: `${client} / ${projectCode} / ${product} : mois manquants en ${year}.`,
          blocking: false,
          year,
        });
      }
      const december = `${year}-12`;
      const bdec = bp.get(december)?.mrr ?? (wholeBefore ? ZERO : null);
      const adec = ap.get(december)?.mrr ?? (wholeAfter ? ZERO : null);
      const arrBefore = bdec === null ? null : bdec.times(12);
      const arrAfter = adec === null ? null : adec.times(12);
      let status = newSeries
        ? "Nouvelle série"
        : removedSeries
          ? "Série supprimée"
          : missing.length
            ? "Comparaison partielle"
            : "Comparée";
      if (!bp.has(december) || !ap.has(december)) status += " — décembre absent";
      const movements = {} as AnnualImpactRow["movements"];
      for (const [label, field] of Object.entries(IMPACT_FIELDS) as [
        keyof typeof IMPACT_FIELDS,
        keyof CalculatedRow,
      ][]) {
        const old = beforeSeries.reduce((acc, r) => acc.plus(r[field] as Dec), ZERO);
        const next = afterSeries.reduce((acc, r) => acc.plus(r[field] as Dec), ZERO);
        movements[label] = { before: old, after: next, impact: next.minus(old) };
      }
      rows.push({
        scenario,
        client,
        projectCode,
        product,
        year,
        observedMonths: observed.length,
        fullYear: missing.length === 0,
        missingMonths: missing.map((m) => m.slice(5)).join(", "),
        status,
        decemberBefore: bdec,
        decemberAfter: adec,
        decemberDelta: bdec === null || adec === null ? null : adec.minus(bdec),
        arrBefore,
        arrAfter,
        arrDelta: arrBefore === null || arrAfter === null ? null : arrAfter.minus(arrBefore),
        monthlyDelta,
        movements,
      });
    }
  }
  rows.sort((a, b) => {
    const ka = `${a.year}\u0000${a.scenario}\u0000${a.client}\u0000${a.projectCode}\u0000${a.product}`;
    const kb = `${b.year}\u0000${b.scenario}\u0000${b.client}\u0000${b.projectCode}\u0000${b.product}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return { rows, issues, valid: true };
}
