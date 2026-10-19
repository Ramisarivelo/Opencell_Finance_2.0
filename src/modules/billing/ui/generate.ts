import type { BillingSource } from "@/lib/contracts/billing-source";
import { sum } from "@/lib/core/money";
import { type ForecastResult, generateForecast } from "../engine/forecast/generate";
import type { InvoiceReference } from "../engine/reference/invoice-reference";
import type { ManualCompletion } from "../engine/reference/manual";

/**
 * Passerelle entre l'interface et le moteur. Les options `paymentDelayMode` et `scenarios`
 * sont ajoutées au moteur par ailleurs : on les transmet telles quelles, et le filtre par
 * scénario est ré-appliqué ici (idempotent) pour que l'interface reste correcte avec un moteur
 * qui ne les connaît pas encore.
 * TODO : retirer `restrictToScenarios` quand le moteur filtre lui-même les scénarios.
 */
export type BillingGenerateOptions = {
  closing: string;
  strict: boolean;
  scenarios: string[];
  paymentDelayMode: "customer" | "global";
};

export function restrictToScenarios(result: ForecastResult, scenarios: string[]): ForecastResult {
  const keep = new Set(scenarios);
  const belongs = (scenario: string | null | undefined) => !scenario || keep.has(scenario);
  const codes = result.codes.filter((code) => keep.has(code));
  const forecasts = Object.fromEntries(codes.map((code) => [code, result.forecasts[code] ?? []]));
  const summaries = Object.fromEntries(
    Object.entries(result.metadata.scenarios).filter(([code]) => keep.has(code)),
  );
  const errors = result.errors.filter((e) => belongs(e.scenario));
  return {
    ...result,
    codes,
    forecasts,
    decisions: result.decisions.filter((d) => keep.has(d.scenario)),
    errors,
    warnings: result.warnings.filter((w) => belongs(w.scenario)),
    infos: result.infos.filter((i) => belongs(i.scenario)),
    metadata: {
      ...result.metadata,
      scenarios: summaries,
      generatedRows: codes.reduce((n, code) => n + forecasts[code].length, 0),
      complete:
        result.metadata.inputValid && !errors.length && Object.values(summaries).every((s) => s.complete),
    },
  };
}

export function generateBilling(
  source: BillingSource,
  reference: InvoiceReference,
  manual: Record<string, ManualCompletion>,
  options: BillingGenerateOptions,
): ForecastResult {
  const raw = generateForecast(source, {
    reference,
    manual,
    closing: options.closing,
    allowIncomplete: !options.strict,
    paymentDelayMode: options.paymentDelayMode,
    scenarios: options.scenarios,
  } as Parameters<typeof generateForecast>[1]);
  return restrictToScenarios(raw, options.scenarios);
}

export function totalExVat(result: ForecastResult): string {
  return sum(Object.values(result.metadata.scenarios).map((s) => s.totalExVat)).toFixed(2);
}
