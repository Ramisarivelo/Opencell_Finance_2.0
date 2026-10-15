import type { IsoMonth } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { type CalculatedRow, type CalculationIssue, calculateMrr, type MrrInputRow } from "./calculate";
import type { LegacyMovementType as MovementType } from "./schema";

/** Mouvement → champ de la ligne calculée. */
export const MOVEMENT_FIELDS = {
  New: "newMrr",
  Upsell: "upsell",
  Downsell: "downsell",
  Churn: "churn",
} as const satisfies Record<MovementType, keyof CalculatedRow>;

export type MovementRecord = {
  scenario: string;
  client: string;
  projectCode: string;
  product: string;
  seriesId?: string;
  movement: MovementType;
  period: IsoMonth;
  year: number;
  amount: Dec;
  previousMrr: Dec;
  mrrAfter: Dec;
};

/** Mouvements non nuls d'une liste de lignes calculées, dans l'ordre mois / scénario / identité. */
export function movementsOf(rows: Iterable<CalculatedRow>): MovementRecord[] {
  const records: MovementRecord[] = [];
  for (const row of rows) {
    for (const [movement, field] of Object.entries(MOVEMENT_FIELDS) as [
      MovementType,
      keyof CalculatedRow,
    ][]) {
      const amount = row[field] as Dec;
      if (amount.eq(0)) continue;
      records.push({
        scenario: row.scenario,
        client: row.client,
        projectCode: row.projectCode,
        product: row.product,
        seriesId: row.seriesId,
        movement,
        period: row.period,
        year: Number(row.period.slice(0, 4)),
        amount,
        previousMrr: row.previousMrr,
        mrrAfter: row.mrr,
      });
    }
  }
  const order = (r: MovementRecord) =>
    [r.period, r.scenario, r.client, r.projectCode, r.product].join("\u0000");
  return records.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

/**
 * Port de `movement_report` : un calcul invalide ne publie aucun mouvement.
 * New désigne le démarrage / la reprise d'une série projet-produit, pas
 * nécessairement l'arrivée d'un nouveau client.
 */
export function movementReport(rows: MrrInputRow[]): {
  movements: MovementRecord[];
  issues: CalculationIssue[];
} {
  if (rows.length === 0) return { movements: [], issues: [] };
  const result = calculateMrr(rows);
  if (!result.valid) return { movements: [], issues: result.issues };
  return { movements: movementsOf(result.rows), issues: result.issues };
}
