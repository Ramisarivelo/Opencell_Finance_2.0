import { type IsoMonth, monthRange } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import type { MrrInputRow } from "./calculate";
import { buildCodeSeries, type CodeSeries, type DaxClass, isMovementClass } from "./codes";
import type { Horizon, MrrLine, PsRow } from "./model";
import { type MovementType, q } from "./schema";

/**
 * Calculs d'un scénario du module : MRR par code projet et par mois sur tout l'horizon (mois absents
 * = 0, le premier mois de l'horizon sert d'ouverture), mouvements par la règle DAX (`codes.ts`, au
 * niveau code projet × scénario), agrégats mensuels, KPI annuels, séries des graphiques et revenus
 * (Licensing + Professional Services).
 *
 * Le détail par sous-catégorie (produit) est conservé : chaque mouvement d'un code se ventile sur
 * les lignes (client × produit) du code ; la ventilation hérite de la catégorie DAX du code et la
 * somme des écarts des lignes égale l'écart du code (le pont reste exact).
 */

export type MonthBridge = {
  month: IsoMonth;
  actual: boolean;
  opening: Dec;
  /** MRR conservé = clôture hors New / Reactivation / Upsell (= ouverture + Downsell + Churn). */
  carryOver: Dec;
  newMrr: Dec;
  reactivation: Dec;
  upsell: Dec;
  downsell: Dec;
  churn: Dec;
  closing: Dec;
  /** Ouverture + mouvements − clôture (0 par construction). */
  bridgeGap: Dec;
  /** Carry-over − (ouverture + Downsell + Churn), calculés séparément (0 par construction). */
  identityGap: Dec;
};

export type LineContribution = { lineId: string; client: string; product: string; delta: Dec };

export type SubCategoryDetail = { product: string; previous: Dec; after: Dec; delta: Dec };

/** Mouvement d'un code projet (règle DAX) : un par code, mois et scénario. */
export type LineMovement = {
  key: string;
  codeKey: string;
  /** Ligne principale du code (plus forte contribution) : cible par défaut d'une modification. */
  lineId: string;
  contributions: LineContribution[];
  /** Détail par sous-catégorie (produit) : écarts signés, somme = montant du mouvement. */
  bySubCategory: SubCategoryDetail[];
  client: string;
  projectCode: string;
  projectName: string | null;
  product: string;
  type: MovementType;
  month: IsoMonth;
  amount: Dec;
  previousMrr: Dec;
  mrrAfter: Dec;
  actual: boolean;
};

/** Ligne d'une ligne MRR pour un mois : sa part du pont de son code. */
export type LineMonthRow = {
  period: IsoMonth;
  mrr: Dec;
  previousMrr: Dec;
  carryOver: Dec;
  newMrr: Dec;
  reactivation: Dec;
  upsell: Dec;
  downsell: Dec;
  churn: Dec;
  /** Catégorie DAX du code ce mois-là. */
  type: DaxClass;
};

export type ScenarioComputation = {
  months: IsoMonth[];
  closingMonth: IsoMonth;
  /** Séries par code projet (MRR agrégé et classification DAX). */
  codes: CodeSeries[];
  /** Lignes par ligne MRR (une par mois de l'horizon) : part de chaque ligne dans le pont de son code. */
  lineRows: Map<string, LineMonthRow[]>;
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

type Fields = Pick<LineMonthRow, "newMrr" | "reactivation" | "upsell" | "downsell" | "churn">;

const noFields = (): Fields => ({
  newMrr: ZERO,
  reactivation: ZERO,
  upsell: ZERO,
  downsell: ZERO,
  churn: ZERO,
});

/**
 * Part d'une ligne dans le mouvement de son code : l'écart de la ligne hérite de la catégorie DAX du
 * code. Hors mouvement (Carry-over / No MRR), les écarts qui se compensent entre lignes du code
 * sont rangés en Upsell (hausse) et Downsell (baisse) pour que chaque ligne reste équilibrée.
 */
function attribute(type: DaxClass, delta: Dec): Fields {
  const f = noFields();
  if (delta.eq(0)) return f;
  switch (type) {
    case "New":
      f.newMrr = delta;
      break;
    case "Reactivation":
      f.reactivation = delta;
      break;
    case "Upsell":
      f.upsell = delta;
      break;
    case "Downsell":
      f.downsell = delta;
      break;
    case "Churn":
      f.churn = delta;
      break;
    default:
      if (delta.gt(0)) f.upsell = delta;
      else f.downsell = delta;
  }
  return f;
}

/**
 * Rôles de la disposition « Base de facturation » (Opening / Churn / Downsell / Upsell / New / Closing)
 * pour une ligne : la Reactivation est repliée dans New, et les écarts de signe contraire au rôle
 * (New ou Upsell négatif, Churn ou Downsell positif) sont rangés en Downsell / Upsell, car les lecteurs
 * de la facturation n'acceptent que des New / Upsell positifs. Opening + rôles = Closing pour chaque ligne.
 */
export function billingRoles(row: LineMonthRow): {
  churn: Dec;
  downsell: Dec;
  upsell: Dec;
  newMrr: Dec;
} {
  const out = { churn: ZERO, downsell: ZERO, upsell: ZERO, newMrr: ZERO };
  const delta = row.mrr.minus(row.previousMrr);
  if (delta.eq(0)) return out;
  switch (row.type) {
    case "New":
    case "Reactivation":
      if (delta.gt(0)) out.newMrr = delta;
      else out.downsell = delta;
      break;
    case "Churn":
      if (delta.lt(0)) out.churn = delta;
      else out.upsell = delta;
      break;
    case "Downsell":
      if (delta.lt(0)) out.downsell = delta;
      else out.upsell = delta;
      break;
    default:
      if (delta.gt(0)) out.upsell = delta;
      else out.downsell = delta;
  }
  return out;
}

/** Totaux mensuels de la disposition « Base de facturation » (somme des rôles de chaque ligne). */
export function billingMonthly(
  computation: ScenarioComputation,
): Map<IsoMonth, { churn: Dec; downsell: Dec; upsell: Dec; newMrr: Dec }> {
  const result = new Map<IsoMonth, { churn: Dec; downsell: Dec; upsell: Dec; newMrr: Dec }>();
  for (const month of computation.months) {
    result.set(month, { churn: ZERO, downsell: ZERO, upsell: ZERO, newMrr: ZERO });
  }
  for (const rows of computation.lineRows.values()) {
    rows.forEach((row, index) => {
      if (index === 0) return;
      const total = result.get(row.period);
      if (!total) return;
      const roles = billingRoles(row);
      total.churn = total.churn.plus(roles.churn);
      total.downsell = total.downsell.plus(roles.downsell);
      total.upsell = total.upsell.plus(roles.upsell);
      total.newMrr = total.newMrr.plus(roles.newMrr);
    });
  }
  return result;
}

export const MOVEMENT_FIELD: Record<
  MovementType,
  "newMrr" | "reactivation" | "upsell" | "downsell" | "churn"
> = {
  New: "newMrr",
  Reactivation: "reactivation",
  Upsell: "upsell",
  Downsell: "downsell",
  Churn: "churn",
};

function distinct(values: string[]): string {
  const seen = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
  if (seen.length <= 2) return seen.join(" · ");
  return `${seen[0]} · ${seen[1]} (+${seen.length - 2})`;
}

export function computeScenario(
  lines: MrrLine[],
  horizon: Horizon,
  closingMonth: IsoMonth,
  _scenario = "",
): ScenarioComputation {
  const months = horizonMonths(horizon);
  const lineById = new Map(lines.map((line) => [line.id, line]));
  const codes = buildCodeSeries(lines, months);
  const lineRows = new Map<string, LineMonthRow[]>();
  const totals = months.map(() => ({
    opening: ZERO,
    carryOver: ZERO,
    newMrr: ZERO,
    reactivation: ZERO,
    upsell: ZERO,
    downsell: ZERO,
    churn: ZERO,
    closing: ZERO,
  }));
  const movements: LineMovement[] = [];
  const lineValue = (line: MrrLine, month: IsoMonth) => {
    const raw = line.values[month];
    return raw ? new D(raw) : ZERO;
  };
  for (const code of codes) {
    const members = code.lineIds.map((id) => lineById.get(id) as MrrLine);
    for (const line of members) lineRows.set(line.id, []);
    months.forEach((month, i) => {
      const type = code.types[i];
      const total = totals[i];
      const mrr = code.mrr[i];
      const prev = code.prev[i];
      total.opening = total.opening.plus(prev);
      total.closing = total.closing.plus(mrr);
      const added = i > 0 && (type === "New" || type === "Reactivation" || type === "Upsell");
      total.carryOver = total.carryOver.plus(added ? prev : mrr);
      const contributions: LineContribution[] = [];
      for (const line of members) {
        const lineMrr = lineValue(line, month);
        const linePrev = i === 0 ? lineMrr : lineValue(line, months[i - 1]);
        const delta = lineMrr.minus(linePrev);
        const parts = attribute(type, delta);
        lineRows.get(line.id)?.push({
          period: month,
          mrr: q(lineMrr),
          previousMrr: q(linePrev),
          carryOver: q(lineMrr.minus(parts.newMrr).minus(parts.reactivation).minus(parts.upsell)),
          newMrr: q(parts.newMrr),
          reactivation: q(parts.reactivation),
          upsell: q(parts.upsell),
          downsell: q(parts.downsell),
          churn: q(parts.churn),
          type,
        });
        if (i > 0 && !delta.eq(0)) {
          contributions.push({ lineId: line.id, client: line.client, product: line.product, delta });
        }
      }
      if (i === 0 || !isMovementClass(type)) return;
      const amount = mrr.minus(prev);
      if (amount.eq(0)) return;
      total[MOVEMENT_FIELD[type]] = total[MOVEMENT_FIELD[type]].plus(amount);
      const main = [...contributions].sort((a, b) => b.delta.abs().comparedTo(a.delta.abs()))[0];
      const bySub = new Map<string, SubCategoryDetail>();
      for (const line of members) {
        const key = line.product.trim().toLowerCase();
        const detail = bySub.get(key) ?? { product: line.product, previous: ZERO, after: ZERO, delta: ZERO };
        const after = lineValue(line, month);
        const before = lineValue(line, months[i - 1]);
        detail.previous = detail.previous.plus(before);
        detail.after = detail.after.plus(after);
        detail.delta = detail.delta.plus(after.minus(before));
        bySub.set(key, detail);
      }
      movements.push({
        key: `${code.key}|${month}`,
        codeKey: code.key,
        lineId: main?.lineId ?? members[0].id,
        contributions,
        bySubCategory: [...bySub.values()].filter((d) => !d.delta.eq(0)),
        client: distinct(
          contributions.map((c) => c.client).concat(contributions.length ? [] : [members[0].client]),
        ),
        projectCode: code.code,
        projectName: code.projectName,
        product: distinct(contributions.map((c) => c.product)),
        type,
        month,
        amount: q(amount),
        previousMrr: q(prev),
        mrrAfter: q(mrr),
        actual: month <= closingMonth,
      });
    });
  }
  const monthly = months.map((month, index) => {
    const t = totals[index];
    const bridgeGap = q(
      t.opening
        .plus(t.newMrr)
        .plus(t.reactivation)
        .plus(t.upsell)
        .plus(t.downsell)
        .plus(t.churn)
        .minus(t.closing),
    );
    const identityGap = q(t.carryOver.minus(t.opening.plus(t.downsell).plus(t.churn)));
    return {
      month,
      actual: month <= closingMonth,
      opening: q(t.opening),
      carryOver: q(t.carryOver),
      newMrr: q(t.newMrr),
      reactivation: q(t.reactivation),
      upsell: q(t.upsell),
      downsell: q(t.downsell),
      churn: q(t.churn),
      closing: q(t.closing),
      bridgeGap,
      identityGap,
    };
  });
  movements.sort((a, b) => (a.month === b.month ? (a.key < b.key ? -1 : 1) : a.month < b.month ? -1 : 1));
  return { months, closingMonth, codes, lineRows, monthly, movements };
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
  reactivation: Split;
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
    reactivation: split(),
    upsell: split(),
    downsell: split(),
    churn: split(),
    revenue: { licensing: split(), ps: split(), total: split() },
  };
  const psMonthly = psByMonth(ps);
  for (const bridge of months) {
    addSplit(kpis.newMrr, bridge.newMrr, bridge.actual);
    addSplit(kpis.reactivation, bridge.reactivation, bridge.actual);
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
  reactivation: Dec;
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
  let reactivation = ZERO;
  let upsell = ZERO;
  let downsell = ZERO;
  let churn = ZERO;
  return months.map((bridge) => {
    newMrr = newMrr.plus(bridge.newMrr);
    reactivation = reactivation.plus(bridge.reactivation);
    upsell = upsell.plus(bridge.upsell);
    downsell = downsell.plus(bridge.downsell);
    churn = churn.plus(bridge.churn);
    return {
      month: bridge.month,
      actual: bridge.actual,
      carryOver,
      newMrr,
      reactivation,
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

/** Pont annuel d'un client : mêmes colonnes que le pont mensuel, cumulées sur l'exercice. */
export type ClientBridge = {
  /** Clé de regroupement (nom normalisé : casse, accents et ponctuation ignorés). */
  key: string;
  client: string;
  opening: Dec;
  newMrr: Dec;
  reactivation: Dec;
  upsell: Dec;
  downsell: Dec;
  churn: Dec;
  closing: Dec;
  lines: number;
};

/**
 * Pont de l'exercice par client, à partir des parts de chaque ligne (`lineRows`) : ouverture au
 * premier mois, mouvements cumulés, clôture au dernier mois. La somme des clients égale le pont
 * annuel (`yearKpis`). Trié par MRR de clôture décroissant ; les clients sans MRR ni mouvement
 * sur l'exercice sont omis.
 */
export function clientBridges(
  computation: ScenarioComputation,
  lines: MrrLine[],
  year: number,
): ClientBridge[] {
  const months = computation.months.filter((m) => m.startsWith(`${year}-`));
  const first = months[0];
  const last = months[months.length - 1];
  if (!first || !last) return [];
  const byClient = new Map<string, ClientBridge>();
  for (const line of lines) {
    const rows = computation.lineRows.get(line.id);
    if (!rows) continue;
    const key = norm(line.client) || line.client.trim();
    let entry = byClient.get(key);
    if (!entry) {
      entry = {
        key,
        client: line.client.trim(),
        opening: ZERO,
        newMrr: ZERO,
        reactivation: ZERO,
        upsell: ZERO,
        downsell: ZERO,
        churn: ZERO,
        closing: ZERO,
        lines: 0,
      };
      byClient.set(key, entry);
    }
    entry.lines += 1;
    for (const row of rows) {
      if (row.period < first || row.period > last) continue;
      if (row.period === first) entry.opening = entry.opening.plus(row.previousMrr);
      if (row.period === last) entry.closing = entry.closing.plus(row.mrr);
      // Comme le pont mensuel : seuls les codes classés en mouvement comptent. Les écarts qui se
      // compensent entre produits d'un code Carry-over gonfleraient sinon Upsell et Downsell.
      if (!isMovementClass(row.type)) continue;
      entry.newMrr = entry.newMrr.plus(row.newMrr);
      entry.reactivation = entry.reactivation.plus(row.reactivation);
      entry.upsell = entry.upsell.plus(row.upsell);
      entry.downsell = entry.downsell.plus(row.downsell);
      entry.churn = entry.churn.plus(row.churn);
    }
  }
  return [...byClient.values()]
    .filter(
      (c) =>
        !c.opening
          .abs()
          .plus(c.closing.abs())
          .plus(c.newMrr.abs())
          .plus(c.reactivation.abs())
          .plus(c.upsell.abs())
          .plus(c.downsell.abs())
          .plus(c.churn.abs())
          .eq(0),
    )
    .sort((a, b) => b.closing.comparedTo(a.closing) || a.client.localeCompare(b.client));
}
