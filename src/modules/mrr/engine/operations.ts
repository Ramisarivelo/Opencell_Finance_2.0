import type { IsoMonth } from "@/lib/core/dates";
import { type Dec, ZERO } from "@/lib/core/money";
import { type Lang, mrrT } from "../i18n";
import {
  type CalculatedRow,
  calculateMrr,
  identityKey,
  type MrrInputRow,
  type NormalizedRow,
  normalizeRow,
  type OpeningConvention,
  seriesKeyOf,
} from "./calculate";
import { MOVEMENT_FIELDS } from "./movements";
import {
  FREQUENCIES,
  LEGACY_MOVEMENT_TYPES as MOVEMENT_TYPES,
  type LegacyMovementType as MovementType,
  normalizePeriod,
  parseAmount,
} from "./schema";

/**
 * Simulation pure d'une opération sur un mouvement MRR (port de
 * `movement_operations.py`) : aucune sauvegarde, les MRR sources sont décalés.
 *
 * - `add` crée un mouvement absent au mois d'effet, `modify` remplace son montant
 *   (montant signé cible, pas un incrément), `cancel` (alias `delete`) l'annule ;
 * - portée `future` : jusqu'au dernier mois de la série ; `month` : le seul mois
 *   d'effet (un mouvement compensatoire apparaît au mois suivant) ; `period` :
 *   jusqu'à `endPeriod` inclus ;
 * - la fréquence est un attribut de toute la série, jamais un multiplicateur ;
 * - un MRR induit négatif ou un type incompatible avec le MRR précédent refuse
 *   l'opération sans rien modifier.
 */
export class MovementOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MovementOperationError";
  }
}

export type MovementAction = "add" | "modify" | "cancel" | "delete";
export type MovementScope = "month" | "period" | "future";

export type MovementOperation = {
  scenario: string;
  client: string;
  projectCode: string;
  product: string;
  /** Série du module (identifiant de ligne) ; prioritaire sur l'identité. */
  seriesId?: string;
  period: unknown;
  action: string;
  movement: string;
  scope: string;
  /** Nouveau montant signé du mouvement (pas un incrément). */
  amount?: unknown;
  /** Obligatoire uniquement pour la portée `period`. */
  endPeriod?: unknown;
  frequency?: string | null;
};

export type MovementChange = { period: IsoMonth; before: CalculatedRow; after: CalculatedRow };

export type MovementSimulation = {
  operation: MovementOperation & {
    action: "add" | "modify" | "cancel";
    period: IsoMonth;
    amount: Dec;
    endPeriod: IsoMonth | null;
  };
  beforeRows: NormalizedRow[];
  afterRows: NormalizedRow[];
  beforeCalculated: CalculatedRow[];
  afterCalculated: CalculatedRow[];
  delta: Dec;
  affectedPeriods: IsoMonth[];
  /** Lignes recalculées de la série, y compris le successeur compensatoire. */
  changes: MovementChange[];
  notes: string[];
};

function checkedCalculation(
  rows: NormalizedRow[],
  convention: OpeningConvention,
  lang: Lang,
): CalculatedRow[] {
  const t = mrrT(lang);
  if (rows.some((row) => row.openingMrr?.lt(0))) {
    throw new MovementOperationError(t("engine.op.negativeOpening"));
  }
  const result = calculateMrr(
    rows.map((row) => ({ ...row })),
    { openingConvention: convention, lang },
  );
  const blocking = result.issues.filter((issue) => issue.blocking);
  if (blocking.length) {
    throw new MovementOperationError(
      t("engine.op.invalidData", { issues: blocking.map((issue) => issue.message).join("; ") }),
    );
  }
  return result.rows;
}

function rowKey(row: CalculatedRow): string {
  return `${seriesKeyOf(row)}\u0000${row.period}`;
}

const NUMERIC_FIELDS = [
  "mrr",
  "previousMrr",
  "carryOver",
  "newMrr",
  "upsell",
  "downsell",
  "churn",
  "bridgeGap",
  "identityGap",
] as const;

function sameCalculated(a: CalculatedRow, b: CalculatedRow): boolean {
  return (
    a.frequency === b.frequency &&
    a.client === b.client &&
    a.projectCode === b.projectCode &&
    a.product === b.product &&
    NUMERIC_FIELDS.every((field) => a[field].eq(b[field]))
  );
}

function activeMovements(row: CalculatedRow): MovementType[] {
  return MOVEMENT_TYPES.filter((type) => !row[MOVEMENT_FIELDS[type]].eq(0));
}

function frMonthNumeric(month: IsoMonth): string {
  return `${month.slice(5)}/${month.slice(0, 4)}`;
}

export function simulateMovement(
  values: Iterable<MrrInputRow>,
  operation: MovementOperation,
  {
    openingConvention = "new_contract",
    lang = "fr",
  }: { openingConvention?: OpeningConvention; lang?: Lang } = {},
): MovementSimulation {
  const t = mrrT(lang);
  let rows: NormalizedRow[];
  let start: IsoMonth;
  let amount: Dec | null;
  try {
    rows = [...values].map((row) => normalizeRow(row, lang));
    start = normalizePeriod(operation.period, lang);
    amount = parseAmount(operation.amount, { lang });
  } catch (error) {
    throw new MovementOperationError((error as Error).message);
  }
  // « cancel » est le code historique ; « delete » reprend le libellé « Supprimer ».
  const action = operation.action === "delete" ? "cancel" : operation.action;
  if (action !== "add" && action !== "modify" && action !== "cancel") {
    throw new MovementOperationError(t("engine.op.actionExpected"));
  }
  if (!["month", "period", "future"].includes(operation.scope)) {
    throw new MovementOperationError(t("engine.op.scopeExpected"));
  }
  if (!(MOVEMENT_TYPES as readonly string[]).includes(operation.movement)) {
    throw new MovementOperationError(t("engine.op.movementExpected"));
  }
  const movement = operation.movement as MovementType;
  if (
    operation.frequency !== undefined &&
    operation.frequency !== null &&
    !(FREQUENCIES as readonly string[]).includes(operation.frequency)
  ) {
    throw new MovementOperationError(t("engine.op.unknownFrequency"));
  }
  const hasEnd = operation.endPeriod !== undefined && operation.endPeriod !== null;
  if (operation.scope !== "period" && hasEnd) {
    throw new MovementOperationError(t("engine.op.endOnlyPeriod"));
  }
  const identity = [operation.scenario, operation.client, operation.projectCode, operation.product].map((v) =>
    String(v ?? "").trim(),
  );
  const key = operation.seriesId ?? JSON.stringify(identity);
  const before = checkedCalculation(rows, openingConvention, lang);
  const series = rows
    .filter((row) => seriesKeyOf(row) === key)
    .sort((a, b) => (a.period < b.period ? -1 : 1));
  const periods = new Set(series.map((row) => row.period));
  if (series.length === 0 || !periods.has(start)) {
    throw new MovementOperationError(t("engine.op.seriesMissingNoCreate"));
  }
  let end: IsoMonth;
  try {
    end =
      operation.scope === "period"
        ? normalizePeriod(operation.endPeriod, lang)
        : operation.scope === "month"
          ? start
          : series[series.length - 1].period;
  } catch (error) {
    throw new MovementOperationError((error as Error).message);
  }
  if (end < start || !periods.has(end)) {
    throw new MovementOperationError(t("engine.op.invalidScopeEnd"));
  }
  const current = before.find((row) => seriesKeyOf(row) === key && row.period === start);
  if (!current) throw new MovementOperationError(t("engine.op.seriesMissing"));
  const active = activeMovements(current);
  const oldAmount = current[MOVEMENT_FIELDS[movement]];
  if (action === "add" && active.length) {
    throw new MovementOperationError(t("engine.op.movementExists"));
  }
  if ((action === "modify" || action === "cancel") && oldAmount.eq(0)) {
    throw new MovementOperationError(t("engine.op.movementNotFound"));
  }
  let desired: Dec;
  if (action === "cancel") {
    if (amount !== null && !amount.eq(0)) {
      throw new MovementOperationError(t("engine.op.cancelNoAmount"));
    }
    desired = ZERO;
  } else {
    if (amount === null || amount.eq(0)) {
      throw new MovementOperationError(t("engine.op.amountNonZero"));
    }
    const positive = movement === "New" || movement === "Upsell";
    if ((positive && amount.lt(0)) || (!positive && amount.gt(0))) {
      throw new MovementOperationError(t("engine.op.signs"));
    }
    desired = amount;
  }
  const delta = desired.minus(oldAmount);
  const affected = series.filter((row) => row.period >= start && row.period <= end).map((row) => row.period);
  const updated: NormalizedRow[] = rows.map((row) => {
    let next = row;
    const inSeries = seriesKeyOf(row) === key;
    if (inSeries && operation.frequency && action !== "cancel")
      next = { ...next, frequency: operation.frequency };
    if (inSeries && row.period >= start && row.period <= end) {
      const value = (row.mrr ?? ZERO).plus(delta);
      if (value.lt(0)) {
        throw new MovementOperationError(t("engine.op.negativeMrr", { month: frMonthNumeric(row.period) }));
      }
      next = { ...next, mrr: value };
    }
    return next;
  });
  const after = checkedCalculation(updated, openingConvention, lang);
  const target = after.find((row) => seriesKeyOf(row) === key && row.period === start);
  const expectedOk =
    target !== undefined &&
    MOVEMENT_TYPES.every((type) => target[MOVEMENT_FIELDS[type]].eq(type === movement ? desired : ZERO));
  if (!expectedOk) {
    throw new MovementOperationError(t("engine.op.incompatible"));
  }
  const beforeByKey = new Map(before.map((row) => [rowKey(row), row]));
  const changes: MovementChange[] = after
    .filter((row) => seriesKeyOf(row) === key)
    .sort((a, b) => (a.period < b.period ? -1 : 1))
    .flatMap((row) => {
      const previous = beforeByKey.get(rowKey(row));
      return previous && !sameCalculated(previous, row)
        ? [{ period: row.period, before: previous, after: row }]
        : [];
    });
  const notes: string[] = [];
  if (
    operation.frequency &&
    action !== "cancel" &&
    series.some((row) => row.frequency !== operation.frequency)
  ) {
    notes.push(t("engine.op.noteFrequency"));
  }
  if (changes.some((change) => change.period > end)) {
    notes.push(t("engine.op.noteCompensating"));
  }
  for (const change of changes) {
    if (change.period > start) {
      const oldTypes = activeMovements(change.before).sort();
      const newTypes = activeMovements(change.after).sort();
      if (oldTypes.join() !== newTypes.join()) {
        notes.push(
          t("engine.op.noteReclass", {
            month: frMonthNumeric(change.period),
            before: oldTypes.join(", ") || t("engine.op.none"),
            after: newTypes.join(", ") || t("engine.op.none"),
          }),
        );
      }
    }
  }
  return {
    operation: {
      ...operation,
      action,
      scenario: identity[0],
      client: identity[1],
      projectCode: identity[2],
      product: identity[3],
      period: start,
      amount: desired,
      endPeriod: operation.scope === "period" ? end : null,
    },
    beforeRows: rows,
    afterRows: updated,
    beforeCalculated: before,
    afterCalculated: after,
    delta,
    affectedPeriods: affected,
    changes,
    notes,
  };
}

/**
 * Change le niveau de MRR d'une série à partir d'un mois (décalage du même
 * montant sur la portée) : les variations ultérieures sont conservées.
 */
export function shiftLevel(
  values: Iterable<MrrInputRow>,
  {
    seriesId,
    period,
    value,
    scope,
    endPeriod,
    lang = "fr",
  }: {
    seriesId: string;
    period: IsoMonth;
    value: unknown;
    scope: MovementScope;
    endPeriod?: IsoMonth | null;
    lang?: Lang;
  },
): { afterRows: NormalizedRow[]; delta: Dec } {
  const t = mrrT(lang);
  let rows: NormalizedRow[];
  let target: Dec | null;
  try {
    rows = [...values].map((row) => normalizeRow(row, lang));
    target = parseAmount(value, { lang });
  } catch (error) {
    throw new MovementOperationError((error as Error).message);
  }
  if (target === null) throw new MovementOperationError(t("engine.op.enterAmount"));
  if (target.lt(0)) throw new MovementOperationError(t("engine.calc.negativeMrr"));
  const series = rows
    .filter((row) => seriesKeyOf(row) === seriesId)
    .sort((a, b) => (a.period < b.period ? -1 : 1));
  const current = series.find((row) => row.period === period);
  if (!current) throw new MovementOperationError(t("engine.op.monthOutOfHorizon"));
  const end =
    scope === "future"
      ? series[series.length - 1].period
      : scope === "month"
        ? period
        : (endPeriod ?? period);
  if (end < period) throw new MovementOperationError(t("engine.op.invalidScopeEndShort"));
  const delta = target.minus(current.mrr ?? ZERO);
  const afterRows = rows.map((row) => {
    if (seriesKeyOf(row) !== seriesId || row.period < period || row.period > end) return row;
    const next = (row.mrr ?? ZERO).plus(delta);
    if (next.lt(0)) {
      throw new MovementOperationError(t("engine.op.negativeMrr", { month: frMonthNumeric(row.period) }));
    }
    return { ...row, mrr: next };
  });
  return { afterRows, delta };
}

export { identityKey };
