import type { MrrSourceRecord } from "@/lib/contracts/billing-source";
import type { IsoMonth } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";

/**
 * Synthèse de la source de facturation (étape « Vérifier les données ») : MRR à la clôture,
 * MRR de fin d'année, mouvements et revenu par année (année 1 = année du mois de clôture).
 * Licensing = somme des MRR de clôture mensuels de l'année ; Professional Services = somme des
 * montants PS. Calculs en Decimal, montants renvoyés en chaînes décimales.
 */

export const MOVEMENTS = ["New", "Upsell", "Downsell", "Churn"] as const;
export type Movement = (typeof MOVEMENTS)[number];

export type YearSummary = {
  year: number;
  /** 1 pour l'année de clôture, 2 pour la suivante… */
  index: number;
  /** Dernier mois disponible de l'année (décembre si l'horizon la couvre). */
  lastMonth: IsoMonth;
  yearEndMrr: string;
  movements: Record<Movement, string>;
  licensing: string;
  services: string;
  revenue: string;
};

export type ScenarioSummary = {
  scenario: string;
  closingMrr: string;
  years: YearSummary[];
};

const str = (value: Dec) => value.toFixed(2);

/** Synthèse par scénario ; `closing` au format YYYY-MM, `scenarios` filtre facultatif. */
export function summarizeSource(
  records: MrrSourceRecord[],
  closing: IsoMonth,
  scenarios?: string[],
): ScenarioSummary[] {
  const closingYear = Number(closing.slice(0, 4));
  const wanted = scenarios ? new Set(scenarios) : null;
  const byScenario = new Map<string, MrrSourceRecord[]>();
  for (const record of records) {
    if (wanted && !wanted.has(record.scenario)) continue;
    const list = byScenario.get(record.scenario) ?? [];
    list.push(record);
    byScenario.set(record.scenario, list);
  }
  const out: ScenarioSummary[] = [];
  for (const [scenario, list] of byScenario) {
    const closingByMonth = new Map<IsoMonth, Dec>();
    const years = new Map<number, YearSummary & { _ps: Dec; _lic: Dec; _mov: Record<Movement, Dec> }>();
    const ensure = (year: number) => {
      let y = years.get(year);
      if (!y) {
        y = {
          year,
          index: year - closingYear + 1,
          lastMonth: `${year}-01`,
          yearEndMrr: "0.00",
          movements: { New: "0.00", Upsell: "0.00", Downsell: "0.00", Churn: "0.00" },
          licensing: "0.00",
          services: "0.00",
          revenue: "0.00",
          _ps: ZERO,
          _lic: ZERO,
          _mov: { New: ZERO, Upsell: ZERO, Downsell: ZERO, Churn: ZERO },
        };
        years.set(year, y);
      }
      return y;
    };
    for (const record of list) {
      const month = record.period.slice(0, 7);
      const year = Number(month.slice(0, 4));
      if (year < closingYear) continue;
      const amount = new D(record.amount);
      const y = ensure(year);
      if (record.sourceBlock === "Closing") {
        closingByMonth.set(month, (closingByMonth.get(month) ?? ZERO).plus(amount));
        y._lic = y._lic.plus(amount);
      } else if (record.sourceBlock === "Professional Services") {
        y._ps = y._ps.plus(amount);
      } else if ((MOVEMENTS as readonly string[]).includes(record.sourceBlock)) {
        const key = record.sourceBlock as Movement;
        y._mov[key] = y._mov[key].plus(amount);
      }
    }
    const summaries = [...years.values()]
      .sort((a, b) => a.year - b.year)
      .map(({ _ps, _lic, _mov, ...y }) => {
        const lastClosing = [...closingByMonth.keys()]
          .filter((m) => m.startsWith(`${y.year}-`))
          .sort()
          .pop();
        return {
          ...y,
          lastMonth: lastClosing ?? y.lastMonth,
          yearEndMrr: str(lastClosing ? (closingByMonth.get(lastClosing) ?? ZERO) : ZERO),
          movements: {
            New: str(_mov.New),
            Upsell: str(_mov.Upsell),
            Downsell: str(_mov.Downsell),
            Churn: str(_mov.Churn),
          },
          licensing: str(_lic),
          services: str(_ps),
          revenue: str(_lic.plus(_ps)),
        } satisfies YearSummary;
      });
    out.push({ scenario, closingMrr: str(closingByMonth.get(closing) ?? ZERO), years: summaries });
  }
  return out;
}
