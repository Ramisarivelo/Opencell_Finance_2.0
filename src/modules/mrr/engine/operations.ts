import type { IsoMonth } from "@/lib/core/dates";
import { type Dec, ZERO } from "@/lib/core/money";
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

function checkedCalculation(rows: NormalizedRow[], convention: OpeningConvention): CalculatedRow[] {
  if (rows.some((row) => row.openingMrr?.lt(0))) {
    throw new MovementOperationError("Une ouverture MRR négative doit être corrigée.");
  }
  const result = calculateMrr(
    rows.map((row) => ({ ...row })),
    { openingConvention: convention },
  );
  const blocking = result.issues.filter((issue) => issue.blocking);
  if (blocking.length) {
    throw new MovementOperationError(
      `Données MRR invalides : ${blocking.map((issue) => issue.message).join("; ")}`,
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
  { openingConvention = "new_contract" }: { openingConvention?: OpeningConvention } = {},
): MovementSimulation {
  let rows: NormalizedRow[];
  let start: IsoMonth;
  let amount: Dec | null;
  try {
    rows = [...values].map(normalizeRow);
    start = normalizePeriod(operation.period);
    amount = parseAmount(operation.amount);
  } catch (error) {
    throw new MovementOperationError((error as Error).message);
  }
  // « cancel » est le code historique ; « delete » reprend le libellé « Supprimer ».
  const action = operation.action === "delete" ? "cancel" : operation.action;
  if (action !== "add" && action !== "modify" && action !== "cancel") {
    throw new MovementOperationError("Action attendue : add, modify ou delete.");
  }
  if (!["month", "period", "future"].includes(operation.scope)) {
    throw new MovementOperationError("Portée attendue : month, period ou future.");
  }
  if (!(MOVEMENT_TYPES as readonly string[]).includes(operation.movement)) {
    throw new MovementOperationError("Mouvement attendu : New, Upsell, Downsell ou Churn.");
  }
  const movement = operation.movement as MovementType;
  if (
    operation.frequency !== undefined &&
    operation.frequency !== null &&
    !(FREQUENCIES as readonly string[]).includes(operation.frequency)
  ) {
    throw new MovementOperationError("Fréquence inconnue.");
  }
  const hasEnd = operation.endPeriod !== undefined && operation.endPeriod !== null;
  if (operation.scope !== "period" && hasEnd) {
    throw new MovementOperationError("Une date de fin ne s'applique qu'à la portée period.");
  }
  const identity = [operation.scenario, operation.client, operation.projectCode, operation.product].map((v) =>
    String(v ?? "").trim(),
  );
  const key = operation.seriesId ?? JSON.stringify(identity);
  const before = checkedCalculation(rows, openingConvention);
  const series = rows
    .filter((row) => seriesKeyOf(row) === key)
    .sort((a, b) => (a.period < b.period ? -1 : 1));
  const periods = new Set(series.map((row) => row.period));
  if (series.length === 0 || !periods.has(start)) {
    throw new MovementOperationError(
      "Série ou mois d'effet absent ; aucune ligne n'est créée implicitement.",
    );
  }
  let end: IsoMonth;
  try {
    end =
      operation.scope === "period"
        ? normalizePeriod(operation.endPeriod)
        : operation.scope === "month"
          ? start
          : series[series.length - 1].period;
  } catch (error) {
    throw new MovementOperationError((error as Error).message);
  }
  if (end < start || !periods.has(end)) {
    throw new MovementOperationError("Fin de portée invalide ou hors de l'horizon disponible.");
  }
  const current = before.find((row) => seriesKeyOf(row) === key && row.period === start);
  if (!current) throw new MovementOperationError("Série ou mois d'effet absent.");
  const active = activeMovements(current);
  const oldAmount = current[MOVEMENT_FIELDS[movement]];
  if (action === "add" && active.length) {
    throw new MovementOperationError("Un mouvement existe déjà à ce mois ; utilisez modify ou cancel.");
  }
  if ((action === "modify" || action === "cancel") && oldAmount.eq(0)) {
    throw new MovementOperationError("Le mouvement demandé n'existe pas au mois d'effet.");
  }
  let desired: Dec;
  if (action === "cancel") {
    if (amount !== null && !amount.eq(0)) {
      throw new MovementOperationError("Une annulation n'accepte pas de nouveau montant non nul.");
    }
    desired = ZERO;
  } else {
    if (amount === null || amount.eq(0)) {
      throw new MovementOperationError("Saisissez un montant non nul ; pour supprimer, utilisez delete.");
    }
    const positive = movement === "New" || movement === "Upsell";
    if ((positive && amount.lt(0)) || (!positive && amount.gt(0))) {
      throw new MovementOperationError("New/Upsell doivent être positifs, Downsell/Churn négatifs.");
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
        throw new MovementOperationError(
          `L'opération induit un MRR négatif en ${frMonthNumeric(row.period)}.`,
        );
      }
      next = { ...next, mrr: value };
    }
    return next;
  });
  const after = checkedCalculation(updated, openingConvention);
  const target = after.find((row) => seriesKeyOf(row) === key && row.period === start);
  const expectedOk =
    target !== undefined &&
    MOVEMENT_TYPES.every((type) => target[MOVEMENT_FIELDS[type]].eq(type === movement ? desired : ZERO));
  if (!expectedOk) {
    throw new MovementOperationError(
      "Type ou montant incompatible avec le MRR précédent : New exige zéro avant, " +
        "Upsell/Downsell un MRR positif avant et après, Churn un arrêt complet à zéro.",
    );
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
    notes.push("La fréquence est mise à jour sur toute la série ; le MRR reste mensuel, sans conversion.");
  }
  if (changes.some((change) => change.period > end)) {
    notes.push("Le mois suivant la portée comporte un mouvement compensatoire ; vérifiez l'aperçu.");
  }
  for (const change of changes) {
    if (change.period > start) {
      const oldTypes = activeMovements(change.before).sort();
      const newTypes = activeMovements(change.after).sort();
      if (oldTypes.join() !== newTypes.join()) {
        notes.push(
          `Classification recalculée en ${frMonthNumeric(change.period)} : ${oldTypes.join(", ") || "aucun"} → ${newTypes.join(", ") || "aucun"}.`,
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
  }: {
    seriesId: string;
    period: IsoMonth;
    value: unknown;
    scope: MovementScope;
    endPeriod?: IsoMonth | null;
  },
): { afterRows: NormalizedRow[]; delta: Dec } {
  let rows: NormalizedRow[];
  let target: Dec | null;
  try {
    rows = [...values].map(normalizeRow);
    target = parseAmount(value);
  } catch (error) {
    throw new MovementOperationError((error as Error).message);
  }
  if (target === null) throw new MovementOperationError("Saisissez un montant (0 pour arrêter la ligne).");
  if (target.lt(0)) throw new MovementOperationError("Le MRR doit être positif ou nul.");
  const series = rows
    .filter((row) => seriesKeyOf(row) === seriesId)
    .sort((a, b) => (a.period < b.period ? -1 : 1));
  const current = series.find((row) => row.period === period);
  if (!current) throw new MovementOperationError("Mois hors de l'horizon de la ligne.");
  const end =
    scope === "future"
      ? series[series.length - 1].period
      : scope === "month"
        ? period
        : (endPeriod ?? period);
  if (end < period) throw new MovementOperationError("Fin de portée invalide.");
  const delta = target.minus(current.mrr ?? ZERO);
  const afterRows = rows.map((row) => {
    if (seriesKeyOf(row) !== seriesId || row.period < period || row.period > end) return row;
    const next = (row.mrr ?? ZERO).plus(delta);
    if (next.lt(0)) {
      throw new MovementOperationError(`L'opération induit un MRR négatif en ${frMonthNumeric(row.period)}.`);
    }
    return { ...row, mrr: next };
  });
  return { afterRows, delta };
}

export { identityKey };
