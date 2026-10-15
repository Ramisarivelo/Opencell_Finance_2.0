import { addMonths, type IsoMonth } from "@/lib/core/dates";
import { type Dec, ZERO } from "@/lib/core/money";
import { FREQUENCIES, normalizePeriod, normalizeVat, parseAmount, q } from "./schema";

/**
 * Calcul du pont MRR (port de `mrr_input/calculations.py`).
 *
 * Pour chaque série (scénario × client × projet × produit) triée par mois :
 * MRR précédent, carry-over, New, Upsell, Downsell, Churn, écart de pont et
 * écart d'identité. Les règles sont celles de l'ancienne application :
 *
 * - carry-over = min(MRR, précédent) si les deux sont positifs ;
 * - New = MRR si précédent nul et MRR positif ;
 * - Upsell = MRR − précédent si précédent > 0 et MRR > précédent ;
 * - Downsell = MRR − précédent si 0 < MRR < précédent (négatif) ;
 * - Churn = −précédent si précédent > 0 et MRR nul ;
 * - écart pont = précédent + New + Upsell + Downsell + Churn − MRR ;
 * - écart identité = carry-over + New + Upsell − MRR.
 *
 * Ouverture du premier mois d'une série : `openingMrr` s'il est fourni, sinon
 * le MRR du mois (convention « reference », pas de New) ou zéro (« new_contract »).
 */
export type OpeningConvention = "reference" | "new_contract";

export type MrrInputRow = {
  scenario: unknown;
  client: unknown;
  projectCode: unknown;
  product: unknown;
  frequency: unknown;
  period: unknown;
  mrr: unknown;
  openingMrr?: unknown;
  vatPercent?: unknown;
  /** Identifiant de série explicite (ligne du module) ; sinon clé scénario × client × projet × produit. */
  seriesId?: string;
};

export type NormalizedRow = {
  scenario: string;
  client: string;
  projectCode: string;
  product: string;
  frequency: string;
  period: IsoMonth;
  mrr: Dec | null;
  openingMrr: Dec | null;
  vatPercent: Dec | null;
  seriesId?: string;
};

export type CalculatedRow = {
  scenario: string;
  client: string;
  projectCode: string;
  product: string;
  frequency: string;
  period: IsoMonth;
  seriesId?: string;
  mrr: Dec;
  previousMrr: Dec;
  carryOver: Dec;
  newMrr: Dec;
  upsell: Dec;
  downsell: Dec;
  churn: Dec;
  bridgeGap: Dec;
  identityGap: Dec;
};

export type CalculationIssue = {
  code: string;
  message: string;
  severity: "ERROR" | "WARNING";
  blocking: boolean;
  key?: string[];
  period?: IsoMonth;
};

export type CalculationResult = {
  rows: CalculatedRow[];
  issues: CalculationIssue[];
  valid: boolean;
};

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

/** Normalise une ligne saisie ou importée ; lève sur un mois, un montant ou une TVA invalide. */
export function normalizeRow(row: MrrInputRow): NormalizedRow {
  return {
    scenario: text(row.scenario),
    client: text(row.client),
    projectCode: text(row.projectCode),
    product: text(row.product),
    frequency: text(row.frequency),
    period: normalizePeriod(row.period),
    mrr: parseAmount(row.mrr),
    openingMrr: parseAmount(row.openingMrr),
    vatPercent: normalizeVat(row.vatPercent),
    seriesId: row.seriesId,
  };
}

export function identityKey(row: { scenario: string; client: string; projectCode: string; product: string }) {
  return [row.scenario, row.client, row.projectCode, row.product];
}

export function seriesKeyOf(row: NormalizedRow | CalculatedRow): string {
  return row.seriesId ?? JSON.stringify(identityKey(row));
}

/** Mouvements d'un mois à partir du MRR précédent et du MRR courant. */
export function bridgeStep(previous: Dec, current: Dec) {
  const carryOver = current.gt(0) && previous.gt(0) ? (current.lt(previous) ? current : previous) : ZERO;
  const newMrr = previous.eq(0) && current.gt(0) ? current : ZERO;
  const upsell = previous.gt(0) && current.gt(previous) ? current.minus(previous) : ZERO;
  const downsell = current.gt(0) && current.lt(previous) ? current.minus(previous) : ZERO;
  const churn = previous.gt(0) && current.eq(0) ? previous.neg() : ZERO;
  const bridgeGap = q(previous.plus(newMrr).plus(upsell).plus(downsell).plus(churn).minus(current));
  const identityGap = q(carryOver.plus(newMrr).plus(upsell).minus(current));
  return { carryOver, newMrr, upsell, downsell, churn, bridgeGap, identityGap };
}

function calculateSeries(series: NormalizedRow[], result: CalculationResult, convention: OpeningConvention) {
  series.sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
  let previousPeriod: IsoMonth | null = null;
  let previousMrr: Dec | null = null;
  for (const row of series) {
    const key = identityKey(row);
    if (row.mrr === null) {
      result.issues.push({
        code: "MISSING_MRR",
        message: "MRR vide : renseigner une valeur ou déclarer explicitement zéro.",
        severity: "ERROR",
        blocking: true,
        key,
        period: row.period,
      });
      previousPeriod = row.period;
      continue;
    }
    if (row.mrr.lt(0)) {
      result.issues.push({
        code: "NEGATIVE_MRR",
        message: "Le MRR doit être positif ou nul.",
        severity: "ERROR",
        blocking: true,
        key,
        period: row.period,
      });
    }
    if (previousPeriod !== null) {
      const expected = addMonths(previousPeriod, 1);
      if (row.period === previousPeriod) {
        result.issues.push({
          code: "DUPLICATE_PERIOD",
          message: "Deux valeurs existent pour la même série et le même mois.",
          severity: "ERROR",
          blocking: true,
          key,
          period: row.period,
        });
      } else if (row.period !== expected) {
        result.issues.push({
          code: "MISSING_PERIOD",
          message: `Mois manquant entre ${previousPeriod.slice(5)}/${previousPeriod.slice(0, 4)} et ${row.period.slice(5)}/${row.period.slice(0, 4)}.`,
          severity: "ERROR",
          blocking: true,
          key,
          period: row.period,
        });
      }
    }
    if (previousMrr === null) {
      if (row.openingMrr !== null) previousMrr = row.openingMrr;
      else if (convention === "reference") previousMrr = row.mrr;
      else previousMrr = ZERO;
    }
    const current = row.mrr;
    const step = bridgeStep(previousMrr, current);
    result.rows.push({
      scenario: row.scenario,
      client: row.client,
      projectCode: row.projectCode,
      product: row.product,
      frequency: row.frequency,
      period: row.period,
      seriesId: row.seriesId,
      mrr: q(current),
      previousMrr: q(previousMrr),
      carryOver: q(step.carryOver),
      newMrr: q(step.newMrr),
      upsell: q(step.upsell),
      downsell: q(step.downsell),
      churn: q(step.churn),
      bridgeGap: step.bridgeGap,
      identityGap: step.identityGap,
    });
    previousMrr = current;
    previousPeriod = row.period;
  }
}

/** Calcule les mouvements à partir des montants mensuels (port de `calculate_mrr`). */
export function calculateMrr(
  values: Iterable<MrrInputRow>,
  { openingConvention = "new_contract" }: { openingConvention?: OpeningConvention } = {},
): CalculationResult {
  const result: CalculationResult = { rows: [], issues: [], valid: true };
  let rows: NormalizedRow[];
  try {
    rows = [...values].map(normalizeRow);
  } catch (error) {
    result.issues.push({
      code: "INVALID_INPUT",
      message: (error as Error).message,
      severity: "ERROR",
      blocking: true,
    });
    result.valid = false;
    return result;
  }
  if (rows.length === 0) {
    result.issues.push({
      code: "EMPTY_MRR",
      message: "Aucune ligne MRR fournie.",
      severity: "ERROR",
      blocking: true,
    });
    result.valid = false;
    return result;
  }
  const groups = new Map<string, NormalizedRow[]>();
  const frequencies = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = identityKey(row);
    if (!row.scenario) {
      result.issues.push({
        code: "MISSING_SCENARIO",
        message: "Scénario obligatoire.",
        severity: "ERROR",
        blocking: true,
      });
    }
    if (!row.client || !row.projectCode || !row.product) {
      result.issues.push({
        code: "MISSING_IDENTITY",
        message: "Client, projet et produit sont obligatoires.",
        severity: "ERROR",
        blocking: true,
        key,
      });
    }
    if (!(FREQUENCIES as readonly string[]).includes(row.frequency)) {
      result.issues.push({
        code: "INVALID_FREQUENCY",
        message: "Fréquence Monthly, Annual, Semi-annual ou Quarterly attendue.",
        severity: "ERROR",
        blocking: true,
        key,
        period: row.period,
      });
    }
    const series = seriesKeyOf(row);
    if (!groups.has(series)) groups.set(series, []);
    groups.get(series)?.push(row);
    if (!frequencies.has(series)) frequencies.set(series, new Set());
    frequencies.get(series)?.add(row.frequency);
  }
  for (const [series, group] of groups) {
    if ((frequencies.get(series)?.size ?? 0) > 1) {
      result.issues.push({
        code: "INCONSISTENT_FREQUENCY",
        message: "La fréquence varie dans une même série MRR.",
        severity: "ERROR",
        blocking: true,
        key: identityKey(group[0]),
      });
    }
    calculateSeries(group, result, openingConvention);
  }
  result.valid = !result.issues.some((issue) => issue.blocking);
  return result;
}

export function blockingIssues(result: { issues: CalculationIssue[] }): CalculationIssue[] {
  return result.issues.filter((issue) => issue.blocking);
}
