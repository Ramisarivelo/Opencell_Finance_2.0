import type { BillingSource } from "@/lib/contracts/billing-source";
import { addDays, addMonths, type IsoMonth, monthOf, parts } from "@/lib/core/dates";
import { type Dec, dec, ZERO } from "@/lib/core/money";
import type { SheetControls } from "../reader/types";
import type { ForecastResult } from "./generate";

/**
 * Contrôles du Forecast généré (port de `mrr_controls.generated_services` et `coverage`).
 */

const TOLERANCE = dec("0.01");

function monthsBetween(a: IsoMonth, b: IsoMonth): number {
  const pa = parts(`${a}-01`);
  const pb = parts(`${b}-01`);
  return (pb.year - pa.year) * 12 + pb.month - pa.month;
}

/** Services générés = ligne Total de NON RECURRING REVENUE, pour chaque mois après la clôture. */
export function generatedServices(
  forecast: ForecastResult,
  controls: Record<string, SheetControls>,
  scenario: string,
): Record<string, unknown>[] {
  const closing = forecast.metadata.closingMonth;
  const expected = controls[scenario]?.servicesTotal ?? {};
  const generated = new Map<IsoMonth, Dec>();
  for (const row of forecast.forecasts[scenario] ?? []) {
    if (row.kind !== "services" || !row.periodStartDate) continue;
    const month = monthOf(row.periodStartDate);
    generated.set(month, (generated.get(month) ?? ZERO).plus(dec(row.baseAmountExVat)));
  }
  const gaps: Record<string, unknown>[] = [];
  for (const [period, value] of Object.entries(expected)) {
    const month = monthOf(period);
    const total = generated.get(month) ?? ZERO;
    if (closing && month > closing && total.minus(value).abs().gt(TOLERANCE)) {
      gaps.push({ month, generated: total, total: dec(value), gap: total.minus(value) });
    }
  }
  return gaps;
}

/**
 * Montant facturé étalé sur la période couverte (montant / N) = Closing MRR, ligne par ligne.
 * `alreadyBilled` : mois couverts par une facture antérieure à la clôture, donc absents du Forecast.
 */
export function coverage(forecast: ForecastResult, source: BillingSource, scenario: string) {
  const closing = forecast.metadata.closingMonth as IsoMonth;
  const lines = new Map<string, Map<IsoMonth, Dec>>();
  for (const record of source.records) {
    if (
      record.scenario !== scenario ||
      record.revenueCategory !== "Licensing" ||
      record.sourceBlock !== "Closing"
    ) {
      continue;
    }
    const series = lines.get(record.rowKey) ?? new Map<IsoMonth, Dec>();
    lines.set(record.rowKey, series);
    series.set(monthOf(record.period), dec(record.amount));
  }
  const spread = new Map<string, Dec>();
  const regimes = new Map<string, Set<string>>();
  for (const row of forecast.forecasts[scenario] ?? []) {
    if (row.kind !== "licensing") continue;
    const ref = row.sourceRefs.find((r) => r.role === "Closing");
    if (!ref?.line || !row.periodStartDate || !row.periodEndDate) continue;
    const start = monthOf(row.periodStartDate);
    const end = monthOf(addDays(row.periodEndDate, 1));
    const count = monthsBetween(start, end) || 1;
    if (count > 1 && row.anchorDate) {
      const set = regimes.get(ref.line) ?? new Set<string>();
      set.add(`${count}|${monthOf(row.anchorDate)}`);
      regimes.set(ref.line, set);
    }
    for (let i = 0; i < count; i++) {
      const key = `${ref.line}|${addMonths(start, i)}`;
      spread.set(key, (spread.get(key) ?? ZERO).plus(dec(row.baseAmountExVat).div(count)));
    }
  }
  const coveredBeforeClosing = (line: string, month: IsoMonth) => {
    for (const regime of regimes.get(line) ?? []) {
      const [count, anchor] = regime.split("|");
      const n = Number(count);
      const offset = ((monthsBetween(anchor, month) % n) + n) % n;
      if (addMonths(month, -offset) <= closing) return true;
    }
    return false;
  };
  const gaps: Record<string, unknown>[] = [];
  const alreadyBilled: { line: string; month: IsoMonth; mrr: Dec }[] = [];
  let checked = 0;
  for (const [line, series] of lines) {
    for (const [month, amount] of series) {
      if (month <= closing) continue;
      checked += 1;
      const billed = spread.get(`${line}|${month}`) ?? ZERO;
      if (billed.minus(amount).abs().lte(TOLERANCE)) continue;
      if (billed.isZero() && coveredBeforeClosing(line, month))
        alreadyBilled.push({ line, month, mrr: amount });
      else gaps.push({ line, month, billed, mrr: amount, gap: billed.minus(amount) });
    }
  }
  return { gaps, alreadyBilled, checked };
}
