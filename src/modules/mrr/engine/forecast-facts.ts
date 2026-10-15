import type { IsoMonth } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import {
  type Actuals,
  allocateInvoice,
  classifyInvoice,
  contentFromActuals,
  frequencyFromCoverage,
  identityKeyOf,
} from "./actuals";
import type { ContentLine, ContentPs, ContentScenario, Horizon, MrrContent } from "./model";
import { resolveScenarioLabels } from "./scenario-codes";
import { type Frequency, q } from "./schema";

/**
 * Mois de PRÉVISION déjà présents dans le modèle Power BI : lignes de `Fact_Revenue` dont la Source
 * n'est ni Pennylane ni Legacy, avec leur colonne `Scenario`.
 *
 * Règles (documentées dans docs/mrr-fact-revenue-forecast.md) :
 * 1. Classement Licensing / Professional Services et identité (client, code projet, produit) : comme
 *    les mois réels (`classifyInvoice`, Long code puis Short code, End customer puis Billable customer).
 * 2. Montant et mois d'une ligne, par ordre de priorité :
 *    A. colonne `MRR` non nulle et `Period` lisible : MRR au mois de `Period` ;
 *    B. sinon `Base Amount Ex VAT` avec `Period start date` → `Period end date` : montant étalé sur les
 *       mois de la période de service (prorata de jours, comme une facture réelle) ;
 *    C. sinon `Base Amount Ex VAT` au mois de `Period` ;
 *    D. sinon la ligne est ignorée (comptée dans le rapport).
 * 3. Seuls les mois postérieurs à la clôture et dans l'horizon sont repris ; les montants d'un même
 *    scénario × identité × mois s'additionnent.
 * 4. `Scenario` → scénario du module par la table d'alias (« Base case » → BC…) ; une valeur inconnue
 *    devient un scénario libre (code dérivé, libellé d'origine conservé).
 */

export type ForecastIdentity = {
  key: string;
  client: string;
  projectCode: string;
  projectName: string | null;
  product: string;
  frequency: Frequency;
  vatPercent: "0" | "20" | null;
  values: Map<IsoMonth, Dec>;
};

export type ForecastScenario = {
  scenario: ContentScenario;
  licensing: ForecastIdentity[];
  ps: ForecastIdentity[];
};

export type ForecastReport = {
  rows: number;
  usedMrrColumn: number;
  usedServicePeriod: number;
  usedPeriodMonth: number;
  ignoredOther: number;
  ignoredWithoutCode: number;
  ignoredWithoutAmount: number;
  scenarios: { code: string; label: string; sourceLabel: string | null; lines: number; months: number }[];
};

export type ForecastDerivation = { scenarios: ForecastScenario[]; report: ForecastReport };

type Builder = Omit<ForecastIdentity, "values"> & { values: Map<IsoMonth, Dec> };

export function deriveForecast(
  lines: FactForecastLine[],
  { closingMonth, horizon }: { closingMonth: IsoMonth; horizon: Horizon },
): ForecastDerivation {
  const report: ForecastReport = {
    rows: lines.length,
    usedMrrColumn: 0,
    usedServicePeriod: 0,
    usedPeriodMonth: 0,
    ignoredOther: 0,
    ignoredWithoutCode: 0,
    ignoredWithoutAmount: 0,
    scenarios: [],
  };
  const labels = resolveScenarioLabels([...new Set(lines.map((l) => l.scenario))]);
  const byScenario = new Map<
    string,
    { code: string; label: string; sources: Set<string>; lic: Map<string, Builder>; ps: Map<string, Builder> }
  >();
  const inRange = (month: IsoMonth) => month > closingMonth && month <= horizon.end && month >= horizon.start;

  for (const line of lines) {
    // Classement : réutilise les règles des mois réels.
    const kind = classify(line);
    if (kind === "other") {
      report.ignoredOther++;
      continue;
    }
    const projectCode = line.longCode?.trim() || line.shortCode?.trim() || "";
    if (!projectCode) {
      report.ignoredWithoutCode++;
      continue;
    }
    // Montants par mois.
    const mrr = line.mrr === null ? null : new D(line.mrr);
    const base = line.baseAmountExVat === null ? null : new D(line.baseAmountExVat);
    let allocations: { month: IsoMonth; amount: Dec }[] = [];
    let coverage: Dec | null = null;
    if (mrr && !mrr.eq(0) && line.periodMonth) {
      allocations = [{ month: line.periodMonth, amount: mrr }];
      report.usedMrrColumn++;
    } else if (
      base &&
      !base.eq(0) &&
      line.periodStartDate &&
      line.periodEndDate &&
      line.periodEndDate >= line.periodStartDate
    ) {
      const spread = allocateInvoice({
        baseAmountExVat: base.toFixed(2),
        periodStartDate: line.periodStartDate,
        periodEndDate: line.periodEndDate,
        accrualDate: null,
        invoiceDate: null,
      });
      allocations = spread.allocations;
      coverage = spread.coveredMonths;
      report.usedServicePeriod++;
    } else if (base && !base.eq(0) && line.periodMonth) {
      allocations = [{ month: line.periodMonth, amount: base }];
      report.usedPeriodMonth++;
    } else {
      report.ignoredWithoutAmount++;
      continue;
    }
    const code = labels.get(line.scenario) as { code: string; label: string };
    let scenario = byScenario.get(code.code);
    if (!scenario) {
      scenario = { code: code.code, label: code.label, sources: new Set(), lic: new Map(), ps: new Map() };
      byScenario.set(code.code, scenario);
    }
    if (line.scenario) scenario.sources.add(line.scenario);
    const product =
      line.revenueSubCategory?.trim() ||
      line.revenueCategory?.trim() ||
      (kind === "ps" ? "Professional Services" : "Licensing");
    const client = line.endCustomer?.trim() || line.billableCustomer?.trim() || "Client inconnu";
    const key = identityKeyOf(projectCode, product, client);
    const map = kind === "ps" ? scenario.ps : scenario.lic;
    let builder = map.get(key);
    if (!builder) {
      builder = {
        key,
        client,
        projectCode,
        projectName: line.project?.trim() || null,
        product,
        frequency: frequencyFromCoverage(coverage) ?? "Monthly",
        vatPercent: null,
        values: new Map(),
      };
      map.set(key, builder);
    }
    for (const { month, amount } of allocations) {
      if (!inRange(month)) continue;
      builder.values.set(month, (builder.values.get(month) ?? ZERO).plus(amount));
    }
  }
  const scenarios: ForecastScenario[] = [];
  for (const entry of byScenario.values()) {
    const finish = (map: Map<string, Builder>, floor: boolean): ForecastIdentity[] =>
      [...map.values()]
        .map((b) => {
          const values = new Map<IsoMonth, Dec>();
          for (const [month, value] of [...b.values].sort(([x], [y]) => (x < y ? -1 : 1))) {
            const amount = q(value);
            if (!amount.eq(0) && !(floor && amount.lt(0))) values.set(month, amount);
          }
          return { ...b, values };
        })
        .filter((b) => b.values.size > 0);
    const licensing = finish(entry.lic, true);
    const ps = finish(entry.ps, false);
    if (licensing.length === 0 && ps.length === 0) continue;
    const months = new Set<IsoMonth>();
    for (const i of [...licensing, ...ps]) for (const m of i.values.keys()) months.add(m);
    scenarios.push({ scenario: { key: entry.code, code: entry.code, label: entry.label }, licensing, ps });
    report.scenarios.push({
      code: entry.code,
      label: entry.label,
      sourceLabel: [...entry.sources].join(" / ") || null,
      lines: licensing.length,
      months: months.size,
    });
  }
  return { scenarios, report };
}

function classify(line: FactForecastLine): "licensing" | "ps" | "other" {
  return classifyInvoice({
    revenueCategory: line.revenueCategory,
    revenueSubCategory: line.revenueSubCategory,
  });
}

/**
 * Contenu d'un MRR « à partir de Power BI » : mois réels = Fact_Revenue réel (`actuals`), mois de
 * prévision = lignes prévisionnelles du modèle par scénario. Pour chaque scénario, les lignes réelles
 * sont prolongées à plat depuis la clôture, puis les mois présents dans le modèle (même client, code
 * et produit) les remplacent ; les identités présentes seulement dans le modèle sont ajoutées. Sans
 * ligne prévisionnelle, repli sur les deux scénarios par défaut prolongés à plat.
 */
export function contentFromFacts(
  actuals: Actuals,
  forecast: ForecastDerivation | null,
  defaults: ContentScenario[],
  horizon: Horizon,
): { content: MrrContent; usedForecast: boolean } {
  if (!forecast || forecast.scenarios.length === 0) {
    return { content: contentFromActuals(actuals, defaults, horizon), usedForecast: false };
  }
  const scenarios = forecast.scenarios.map((s) => s.scenario);
  const base = contentFromActuals(actuals, scenarios, horizon);
  const lines: ContentLine[] = [];
  const ps: ContentPs[] = base.ps.filter((row) => row.month <= actuals.closingMonth);
  for (const entry of forecast.scenarios) {
    const key = entry.scenario.key;
    const own = base.lines.filter((l) => l.scenarioKey === key);
    const byKey = new Map(own.map((l) => [identityKeyOf(l.projectCode, l.product, l.client), l] as const));
    const byCodeProduct = new Map<string, ContentLine[]>();
    for (const l of own) {
      const k = `${norm(l.projectCode)}\u0000${norm(l.product)}`;
      byCodeProduct.set(k, [...(byCodeProduct.get(k) ?? []), l]);
    }
    const merged = new Map<ContentLine, ContentLine>(own.map((l) => [l, { ...l, values: { ...l.values } }]));
    for (const identity of entry.licensing) {
      let target = byKey.get(identity.key);
      if (!target) {
        const candidates =
          byCodeProduct.get(`${norm(identity.projectCode)}\u0000${norm(identity.product)}`) ?? [];
        if (candidates.length === 1) target = candidates[0];
      }
      if (target) {
        const out = merged.get(target) as ContentLine;
        for (const [month, amount] of identity.values) out.values[month] = amount.toFixed(2);
        continue;
      }
      const values: Record<IsoMonth, string> = {};
      for (const [month, amount] of identity.values) values[month] = amount.toFixed(2);
      const created: ContentLine = {
        scenarioKey: key,
        client: identity.client,
        projectCode: identity.projectCode,
        projectName: identity.projectName,
        startDate: null,
        product: identity.product,
        frequency: identity.frequency,
        vatPercent: identity.vatPercent,
        origin: "fact_revenue",
        values,
      };
      merged.set(created, created);
    }
    lines.push(...merged.values());
    // PS prévisionnels du modèle : ils remplacent les PS des mois futurs (aucun PS futur côté réel).
    for (const identity of entry.ps) {
      for (const [month, amount] of identity.values) {
        ps.push({
          scenarioKey: key,
          client: identity.client,
          projectCode: identity.projectCode,
          projectName: identity.projectName,
          product: identity.product,
          month,
          amount: amount.toFixed(2),
          vatPercent: identity.vatPercent,
          source: "fact_revenue",
          sourceSheet: "Fact_Revenue (prévision)",
          sourceCell: null,
        });
      }
    }
  }
  return { content: { horizon, scenarios, lines, ps }, usedForecast: true };
}
