import { type IsoMonth, monthRange } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { bridgeStep, type CalculatedRow, type MrrInputRow } from "./calculate";
import type { Horizon, MrrLine, PsRow } from "./model";
import { type MovementType, q } from "./schema";

/**
 * Calculs d'un scénario du module : pont par ligne et par mois sur tout
 * l'horizon (mois absents = 0, convention « reference » au premier mois de
 * l'horizon, qui sert d'ouverture), agrégats mensuels, KPI annuels, séries des
 * graphiques et revenus (Licensing + Professional Services).
 */

export type MonthBridge = {
  month: IsoMonth;
  actual: boolean;
  opening: Dec;
  carryOver: Dec;
  newMrr: Dec;
  upsell: Dec;
  downsell: Dec;
  churn: Dec;
  closing: Dec;
  bridgeGap: Dec;
  identityGap: Dec;
};

export type LineMovement = {
  lineId: string;
  client: string;
  projectCode: string;
  product: string;
  type: MovementType;
  month: IsoMonth;
  amount: Dec;
  previousMrr: Dec;
  mrrAfter: Dec;
  actual: boolean;
};

export type ScenarioComputation = {
  months: IsoMonth[];
  closingMonth: IsoMonth;
  /** Lignes calculées par ligne MRR (une par mois de l'horizon). */
  lineRows: Map<string, CalculatedRow[]>;
  monthly: MonthBridge[];
  movements: LineMovement[];
};

export function horizonMonths(horizon: Horizon): IsoMonth[] {
  return monthRange(horizon.start, horizon.end);
}

/** Lignes du module → lignes d'entrée du moteur (série = identifiant de ligne). */
export function linesToRows(lines: MrrLine[], horizon: Horizon, scenarioCode?: string): MrrInputRow[] {
  const months = horizonMonths(horizon);
  return lines.flatMap((line) =>
    months.map((month) => ({
      scenario: scenarioCode ?? line.scenarioId,
      client: line.client,
      projectCode: line.projectCode,
      product: line.product,
      frequency: line.frequency,
      period: month,
      mrr: line.values[month] ?? "0",
      vatPercent: line.vatPercent,
      seriesId: line.id,
    })),
  );
}

function lineSeries(line: MrrLine, months: IsoMonth[], scenario: string): CalculatedRow[] {
  const rows: CalculatedRow[] = [];
  let previous: Dec | null = null;
  for (const month of months) {
    const raw = line.values[month];
    const current = raw ? new D(raw) : ZERO;
    const prev: Dec = previous ?? current;
    const step = bridgeStep(prev, current);
    rows.push({
      scenario,
      client: line.client,
      projectCode: line.projectCode,
      product: line.product,
      frequency: line.frequency,
      period: month,
      seriesId: line.id,
      mrr: q(current),
      previousMrr: q(prev),
      carryOver: q(step.carryOver),
      newMrr: q(step.newMrr),
      upsell: q(step.upsell),
      downsell: q(step.downsell),
      churn: q(step.churn),
      bridgeGap: step.bridgeGap,
      identityGap: step.identityGap,
    });
    previous = current;
  }
  return rows;
}

const MOVEMENT_FIELD: Record<MovementType, "newMrr" | "upsell" | "downsell" | "churn"> = {
  New: "newMrr",
  Upsell: "upsell",
  Downsell: "downsell",
  Churn: "churn",
};

export function computeScenario(
  lines: MrrLine[],
  horizon: Horizon,
  closingMonth: IsoMonth,
  scenario = "",
): ScenarioComputation {
  const months = horizonMonths(horizon);
  const lineRows = new Map<string, CalculatedRow[]>();
  const totals = months.map(() => ({
    opening: ZERO,
    carryOver: ZERO,
    newMrr: ZERO,
    upsell: ZERO,
    downsell: ZERO,
    churn: ZERO,
    closing: ZERO,
    bridgeGap: ZERO,
    identityGap: ZERO,
  }));
  const movements: LineMovement[] = [];
  for (const line of lines) {
    const rows = lineSeries(line, months, scenario);
    lineRows.set(line.id, rows);
    rows.forEach((row, index) => {
      const total = totals[index];
      total.opening = total.opening.plus(row.previousMrr);
      total.carryOver = total.carryOver.plus(row.carryOver);
      total.newMrr = total.newMrr.plus(row.newMrr);
      total.upsell = total.upsell.plus(row.upsell);
      total.downsell = total.downsell.plus(row.downsell);
      total.churn = total.churn.plus(row.churn);
      total.closing = total.closing.plus(row.mrr);
      total.bridgeGap = total.bridgeGap.plus(row.bridgeGap);
      total.identityGap = total.identityGap.plus(row.identityGap);
      for (const type of ["New", "Upsell", "Downsell", "Churn"] as MovementType[]) {
        const amount = row[MOVEMENT_FIELD[type]];
        if (amount.eq(0)) continue;
        movements.push({
          lineId: line.id,
          client: line.client,
          projectCode: line.projectCode,
          product: line.product,
          type,
          month: row.period,
          amount,
          previousMrr: row.previousMrr,
          mrrAfter: row.mrr,
          actual: row.period <= closingMonth,
        });
      }
    });
  }
  const monthly = months.map((month, index) => ({ month, actual: month <= closingMonth, ...totals[index] }));
  return { months, closingMonth, lineRows, monthly, movements };
}

export function movementAmount(bridge: MonthBridge, type: MovementType): Dec {
  return bridge[MOVEMENT_FIELD[type]];
}

/** Années civiles couvertes par l'horizon (exercice = année civile). */
export function fiscalYears(horizon: Horizon): number[] {
  const first = Number(horizon.start.slice(0, 4));
  const last = Number(horizon.end.slice(0, 4));
  const years: number[] = [];
  for (let year = first; year <= last; year++) {
    // Une année réduite au seul mois d'ouverture (décembre) n'est pas un exercice affichable.
    if (year === first && horizon.start.endsWith("-12") && last > first) continue;
    years.push(year);
  }
  return years;
}

/** Exercice par défaut : celui du mois de clôture s'il est dans l'horizon. */
export function defaultFiscalYear(horizon: Horizon, closingMonth: IsoMonth): number {
  const years = fiscalYears(horizon);
  const closingYear = Number(closingMonth.slice(0, 4));
  return years.includes(closingYear) ? closingYear : (years[years.length - 1] ?? closingYear);
}

export type Split = { actual: Dec; forecast: Dec; total: Dec };

function split(): Split {
  return { actual: ZERO, forecast: ZERO, total: ZERO };
}

function addSplit(target: Split, value: Dec, actual: boolean) {
  if (actual) target.actual = target.actual.plus(value);
  else target.forecast = target.forecast.plus(value);
  target.total = target.total.plus(value);
}

export type YearKpis = {
  year: number;
  months: MonthBridge[];
  startMrr: Dec;
  startMonth: IsoMonth | null;
  endMrr: Dec;
  endMonth: IsoMonth | null;
  newMrr: Split;
  upsell: Split;
  downsell: Split;
  churn: Split;
  revenue: { licensing: Split; ps: Split; total: Split };
};

export function monthsOfYear(computation: ScenarioComputation, year: number): MonthBridge[] {
  return computation.monthly.filter((bridge) => bridge.month.startsWith(`${year}-`));
}

/** PS d'un mois : les lignes réelles avant ou au mois de clôture, prévisionnelles ensuite. */
export function psByMonth(ps: PsRow[]): Map<IsoMonth, Dec> {
  const result = new Map<IsoMonth, Dec>();
  for (const row of ps) result.set(row.month, (result.get(row.month) ?? ZERO).plus(new D(row.amount)));
  return result;
}

export function yearKpis(computation: ScenarioComputation, ps: PsRow[], year: number): YearKpis {
  const months = monthsOfYear(computation, year);
  const kpis: YearKpis = {
    year,
    months,
    startMrr: months[0]?.opening ?? ZERO,
    startMonth: months[0]?.month ?? null,
    endMrr: months[months.length - 1]?.closing ?? ZERO,
    endMonth: months[months.length - 1]?.month ?? null,
    newMrr: split(),
    upsell: split(),
    downsell: split(),
    churn: split(),
    revenue: { licensing: split(), ps: split(), total: split() },
  };
  const psMonthly = psByMonth(ps);
  for (const bridge of months) {
    addSplit(kpis.newMrr, bridge.newMrr, bridge.actual);
    addSplit(kpis.upsell, bridge.upsell, bridge.actual);
    addSplit(kpis.downsell, bridge.downsell, bridge.actual);
    addSplit(kpis.churn, bridge.churn, bridge.actual);
    // Revenu Licensing = MRR du mois (réel : factures étalées ; prévision : MRR saisi).
    addSplit(kpis.revenue.licensing, bridge.closing, bridge.actual);
    const services = psMonthly.get(bridge.month) ?? ZERO;
    addSplit(kpis.revenue.ps, services, bridge.actual);
    addSplit(kpis.revenue.total, bridge.closing.plus(services), bridge.actual);
  }
  return kpis;
}

export type BreakdownPoint = {
  month: IsoMonth;
  actual: boolean;
  carryOver: Dec;
  newMrr: Dec;
  upsell: Dec;
  downsell: Dec;
  churn: Dec;
  closing: Dec;
};

/**
 * Décomposition cumulée sur l'exercice : MRR(m) = report (MRR d'ouverture de
 * l'exercice) + New + Upsell + Downsell + Churn cumulés depuis janvier.
 */
export function breakdownSeries(computation: ScenarioComputation, year: number): BreakdownPoint[] {
  const months = monthsOfYear(computation, year);
  const carryOver = months[0]?.opening ?? ZERO;
  let newMrr = ZERO;
  let upsell = ZERO;
  let downsell = ZERO;
  let churn = ZERO;
  return months.map((bridge) => {
    newMrr = newMrr.plus(bridge.newMrr);
    upsell = upsell.plus(bridge.upsell);
    downsell = downsell.plus(bridge.downsell);
    churn = churn.plus(bridge.churn);
    return {
      month: bridge.month,
      actual: bridge.actual,
      carryOver,
      newMrr,
      upsell,
      downsell,
      churn,
      closing: bridge.closing,
    };
  });
}

export type RevenuePoint = { month: IsoMonth; actual: boolean; licensing: Dec; ps: Dec; total: Dec };

export function revenueSeries(computation: ScenarioComputation, ps: PsRow[], year: number): RevenuePoint[] {
  const psMonthly = psByMonth(ps);
  return monthsOfYear(computation, year).map((bridge) => {
    const services = psMonthly.get(bridge.month) ?? ZERO;
    return {
      month: bridge.month,
      actual: bridge.actual,
      licensing: bridge.closing,
      ps: services,
      total: bridge.closing.plus(services),
    };
  });
}

/** Lignes MRR qui composent le report d'ouverture d'un exercice. */
export function carryOverLines(computation: ScenarioComputation, lines: MrrLine[], year: number) {
  const first = monthsOfYear(computation, year)[0];
  if (!first) return [];
  return lines
    .map((line) => {
      const row = computation.lineRows.get(line.id)?.find((r) => r.period === first.month);
      return { line, amount: row?.previousMrr ?? ZERO };
    })
    .filter((entry) => !entry.amount.eq(0));
}

/** MRR d'une ligne à un mois (0 hors valeurs saisies). */
export function lineValue(line: MrrLine, month: IsoMonth): Dec {
  const raw = line.values[month];
  return raw ? new D(raw) : ZERO;
}
