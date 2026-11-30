import type { IsoMonth } from "@/lib/core/dates";
import { addMonths, monthRange } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { type Actuals, classifyInvoice, contentFromActuals, identityKeyOf } from "./actuals";
import type { ContentLine, ContentPs, ContentScenario, Horizon, MrrContent } from "./model";
import { resolveScenarioLabels } from "./scenario-codes";
import { type Frequency, q } from "./schema";

/**
 * Mois de PRÉVISION déjà présents dans le modèle Power BI : lignes de `Fact_Revenue` dont la Source
 * n'est ni Pennylane ni Legacy, avec leur colonne `Scenario`.
 *
 * Règles (documentées dans docs/mrr-fact-revenue-forecast.md) :
 * 1. MRR = somme de la colonne `MRR` par (scénario × client × code projet × produit × `Period`). Aucun
 *    étalement, aucune dérivation depuis `Base Amount Ex VAT`. Une ligne sans MRR (vide, illisible,
 *    colonne absente) est comptée pour 0 et signalée.
 * 2. Seuls les mois postérieurs à la clôture et dans l'horizon sont repris : les mois ≤ clôture viennent
 *    exclusivement du réel (Pennylane / Legacy).
 * 3. Toutes les sources non réelles sont additionnées ; si plusieurs Source / TransType alimentent la même
 *    cellule (scénario × code × mois), le recouvrement est signalé (risque de double compte).
 * 4. Professional Services : colonne `Revenue MTD` sommée par (scénario × client × code projet × sous-catégorie
 *    × `Period`) pour les lignes classées PS (catégorie « Services »). Jamais `Base Amount Ex VAT`, répété
 *    sur chaque `Period` d'un contrat.
 * 5. `Scenario` → scénario du module par la table d'alias (« Base case » → BC…) ; une valeur inconnue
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

export type ForecastOverlap = {
  scenario: string;
  projectCode: string;
  month: IsoMonth;
  origins: string[];
  amount: string;
};

export type ForecastReport = {
  rows: number;
  /** Lignes dont le MRR (colonne MRR) est repris. */
  usedMrrColumn: number;
  /** Lignes PS dont le Revenue MTD est repris au mois de Period. */
  usedRevenueMtd: number;
  ignoredOther: number;
  ignoredWithoutCode: number;
  /** Lignes sans montant exploitable (MRR vide ou nul, hors PS). */
  ignoredWithoutAmount: number;
  /** Lignes à MRR non nul sans Period lisible. */
  ignoredWithoutPeriod: number;
  /** Lignes à MRR non nul hors de la fenêtre (≤ clôture, avant ouverture ou après l'horizon). */
  outOfRange: number;
  /** Lignes écartées par le filtre de sources. */
  excludedBySource: number;
  /** Cellules (scénario × code × mois) alimentées par plusieurs Source / TransType. */
  overlapCells: number;
  overlaps: ForecastOverlap[];
  /** Σ MRR retenu par Source × TransType (pour repérer les doubles comptes). */
  origins: { source: string; transType: string; lines: number; mrr: string }[];
  scenarios: {
    code: string;
    label: string;
    sourceLabel: string | null;
    lines: number;
    months: number;
    firstMonth: IsoMonth | null;
    lastMonth: IsoMonth | null;
    /** Mois de l'horizon sans aucune ligne de prévision : valeur prolongée à plat du mois précédent. */
    flatMonths: IsoMonth[];
  }[];
};

export type ForecastDerivation = { scenarios: ForecastScenario[]; report: ForecastReport };

type Builder = Omit<ForecastIdentity, "values"> & { values: Map<IsoMonth, Dec> };

/**
 * Ligne de prévision effectivement reprise par `deriveForecast` (mêmes règles) : MRR non nul, ou PS avec un
 * Revenue MTD non nul ; code projet présent. La période et l'horizon sont vérifiés à part.
 */
function usableForecastLine(line: FactForecastLine): boolean {
  const kind = classifyInvoice({
    revenueCategory: line.revenueCategory,
    revenueSubCategory: line.revenueSubCategory,
  });
  const hasMrr = line.mrr !== null && !new D(line.mrr).eq(0);
  const hasPs =
    kind === "ps" &&
    line.revenueMtd !== null &&
    line.revenueMtd !== undefined &&
    !new D(line.revenueMtd).eq(0);
  if (!hasMrr && !hasPs) return false;
  return Boolean(line.longCode?.trim() || line.shortCode?.trim());
}

/**
 * Horizon d'un MRR créé depuis Power BI : l'horizon par défaut (clôture + un exercice), prolongé jusqu'à
 * décembre de la dernière année de prévision du modèle (ex. 2028 disponible dans Fact_Revenue), sans
 * dépasser `maxSpanYears` années depuis le début. Seules comptent les lignes que `deriveForecast` reprendra
 * (sources retenues, montant non nul, code projet), après la clôture.
 */
export function horizonForForecast(
  base: Horizon,
  lines: FactForecastLine[],
  {
    closingMonth,
    sources,
    maxSpanYears,
  }: { closingMonth: IsoMonth; sources?: string[] | null; maxSpanYears: number },
): Horizon {
  const allowed = sources?.length ? new Set(sources.map((s) => norm(s))) : null;
  const limit = `${Number(base.start.slice(0, 4)) + maxSpanYears}-12`;
  let last = base.end;
  for (const line of lines) {
    const month = line.periodMonth;
    if (!month || month <= closingMonth || month <= last || month > limit) continue;
    if (allowed && !allowed.has(norm(line.source))) continue;
    if (!usableForecastLine(line)) continue;
    last = month;
  }
  return last === base.end ? base : { start: base.start, end: `${last.slice(0, 4)}-12` };
}

export function deriveForecast(
  lines: FactForecastLine[],
  {
    closingMonth,
    horizon,
    sources,
  }: {
    closingMonth: IsoMonth;
    horizon: Horizon /** Sources retenues (nul = toutes les non réelles). */;
    sources?: string[] | null;
  },
): ForecastDerivation {
  const report: ForecastReport = {
    rows: lines.length,
    usedMrrColumn: 0,
    usedRevenueMtd: 0,
    ignoredOther: 0,
    ignoredWithoutCode: 0,
    ignoredWithoutAmount: 0,
    ignoredWithoutPeriod: 0,
    outOfRange: 0,
    excludedBySource: 0,
    overlapCells: 0,
    overlaps: [],
    origins: [],
    scenarios: [],
  };
  const allowed = sources?.length ? new Set(sources.map((s) => norm(s))) : null;
  const labels = resolveScenarioLabels([...new Set(lines.map((l) => l.scenario))]);
  const byScenario = new Map<
    string,
    { code: string; label: string; sources: Set<string>; lic: Map<string, Builder>; ps: Map<string, Builder> }
  >();
  const inRange = (month: IsoMonth) => month > closingMonth && month <= horizon.end && month >= horizon.start;
  const cells = new Map<
    string,
    { scenario: string; code: string; month: IsoMonth; origins: Map<string, Dec> }
  >();
  const origins = new Map<string, { source: string; transType: string; lines: number; mrr: Dec }>();

  for (const line of lines) {
    if (allowed && !allowed.has(norm(line.source))) {
      report.excludedBySource++;
      continue;
    }
    const kind = classifyInvoice({
      revenueCategory: line.revenueCategory,
      revenueSubCategory: line.revenueSubCategory,
    });
    const mrr = line.mrr === null ? null : new D(line.mrr);
    const hasMrr = mrr !== null && !mrr.eq(0);
    // PS : colonne Revenue MTD (revenu mensuel de la Period), jamais Base Amount Ex VAT.
    const revenue = line.revenueMtd === null || line.revenueMtd === undefined ? null : new D(line.revenueMtd);
    const hasPs = kind === "ps" && revenue !== null && !revenue.eq(0);
    if (!hasMrr && !hasPs) {
      if (kind === "other") report.ignoredOther++;
      else report.ignoredWithoutAmount++;
      continue;
    }
    const projectCode = line.longCode?.trim() || line.shortCode?.trim() || "";
    if (!projectCode) {
      report.ignoredWithoutCode++;
      continue;
    }
    if (!line.periodMonth) {
      report.ignoredWithoutPeriod++;
      continue;
    }
    if (!inRange(line.periodMonth)) {
      report.outOfRange++;
      continue;
    }
    const month = line.periodMonth;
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
    const builderOf = (map: Map<string, Builder>) => {
      let builder = map.get(key);
      if (!builder) {
        builder = {
          key,
          client,
          projectCode,
          projectName: line.project?.trim() || null,
          product,
          frequency: "Monthly",
          vatPercent: null,
          values: new Map(),
        };
        map.set(key, builder);
      }
      return builder;
    };
    const origin = `${line.source ?? "—"} / ${line.transType ?? "—"}`;
    if (hasMrr && mrr) {
      const builder = builderOf(scenario.lic);
      builder.values.set(month, (builder.values.get(month) ?? ZERO).plus(mrr));
      const cellKey = `${code.code}\u0000${norm(projectCode)}\u0000${month}`;
      const cell = cells.get(cellKey) ?? {
        scenario: code.code,
        code: projectCode,
        month,
        origins: new Map<string, Dec>(),
      };
      cell.origins.set(origin, (cell.origins.get(origin) ?? ZERO).plus(mrr));
      cells.set(cellKey, cell);
      report.usedMrrColumn++;
      const entry = origins.get(origin) ?? {
        source: line.source ?? "—",
        transType: line.transType ?? "—",
        lines: 0,
        mrr: ZERO,
      };
      entry.lines++;
      entry.mrr = entry.mrr.plus(mrr);
      origins.set(origin, entry);
    }
    if (hasPs && revenue) {
      const builder = builderOf(scenario.ps);
      builder.values.set(month, (builder.values.get(month) ?? ZERO).plus(revenue));
      report.usedRevenueMtd++;
    }
  }
  for (const cell of cells.values()) {
    if (cell.origins.size < 2) continue;
    report.overlapCells++;
    if (report.overlaps.length < 50) {
      report.overlaps.push({
        scenario: cell.scenario,
        projectCode: cell.code,
        month: cell.month,
        origins: [...cell.origins.keys()],
        amount: [...cell.origins.values()].reduce((acc, v) => acc.plus(v), ZERO).toFixed(2),
      });
    }
  }
  report.origins = [...origins.values()]
    .map((o) => ({ source: o.source, transType: o.transType, lines: o.lines, mrr: o.mrr.toFixed(2) }))
    .sort((a, b) => Math.abs(Number(b.mrr)) - Math.abs(Number(a.mrr)));

  const scenarios: ForecastScenario[] = [];
  for (const entry of byScenario.values()) {
    const finish = (map: Map<string, Builder>): ForecastIdentity[] =>
      [...map.values()]
        .map((b) => {
          const values = new Map<IsoMonth, Dec>();
          for (const [month, value] of [...b.values].sort(([x], [y]) => (x < y ? -1 : 1))) {
            const amount = q(value);
            if (!amount.eq(0)) values.set(month, amount);
          }
          return { ...b, values };
        })
        .filter((b) => b.values.size > 0);
    const licensing = finish(entry.lic);
    const ps = finish(entry.ps);
    if (licensing.length === 0 && ps.length === 0) continue;
    const months = new Set<IsoMonth>();
    for (const i of licensing) for (const m of i.values.keys()) months.add(m);
    const sorted = [...months].sort();
    const first = sorted[0] ?? null;
    const last = sorted[sorted.length - 1] ?? null;
    const flatMonths =
      first && last
        ? monthRange(addMonths(closingMonth, 1), horizon.end).filter((m) => !months.has(m))
        : monthRange(addMonths(closingMonth, 1), horizon.end);
    scenarios.push({ scenario: { key: entry.code, code: entry.code, label: entry.label }, licensing, ps });
    report.scenarios.push({
      code: entry.code,
      label: entry.label,
      sourceLabel: [...entry.sources].join(" / ") || null,
      lines: licensing.length,
      months: months.size,
      firstMonth: first,
      lastMonth: last,
      flatMonths,
    });
  }
  return { scenarios, report };
}

/** Additionne par identité et par mois les valeurs d'un MRR réel futur à celles de la prévision. */
function mergeIdentities(
  forecast: ForecastIdentity[],
  realFutureIdentities: Actuals["licensing"] | null,
): ForecastIdentity[] {
  if (!realFutureIdentities || realFutureIdentities.length === 0) return forecast;
  const merged = new Map<string, ForecastIdentity>();
  for (const identity of forecast)
    merged.set(identity.key, { ...identity, values: new Map(identity.values) });
  for (const real of realFutureIdentities) {
    const target = merged.get(real.key);
    if (target) {
      for (const [month, amount] of real.values) {
        target.values.set(month, (target.values.get(month) ?? ZERO).plus(amount));
      }
      continue;
    }
    merged.set(real.key, {
      key: real.key,
      client: real.client,
      projectCode: real.projectCode,
      projectName: real.projectName,
      product: real.product,
      frequency: real.frequency,
      vatPercent: real.vatPercent,
      values: new Map(real.values),
    });
  }
  return [...merged.values()];
}

/**
 * Contenu d'un MRR « à partir de Power BI » : mois réels (≤ clôture) = MRR réel de Fact_Revenue
 * (`actuals`), mois de prévision = MRR des lignes prévisionnelles du modèle, par scénario.
 *
 * Mois futurs : MRR réel déjà facturé pour ce mois (`realFuture`) + lignes de prévision, ajoutés par
 * identité (cf. diagnostic Power BI : Oct. 2026 = Forecast 197 129 + Invoice 242 952 + Accrual 8 500).
 * Pour un scénario ayant des lignes de prévision : un mois qui porte au moins une ligne (réelle future ou de
 * prévision)
 * est repris EXCLUSIVEMENT de ces lignes (une identité réelle absente de ce mois vaut 0 : c'est ainsi
 * qu'un arrêt apparaît, au mois exact où Power BI s'arrête) ; un mois sans aucune ligne de prévision
 * prolonge à plat le mois précédent (signalé dans `flatMonths`). Sans ligne de prévision pour un
 * scénario, repli sur les deux scénarios par défaut prolongés à plat.
 */
export function contentFromFacts(
  actuals: Actuals,
  forecast: ForecastDerivation | null,
  defaults: ContentScenario[],
  horizon: Horizon,
  realFuture: Actuals | null = null,
): { content: MrrContent; usedForecast: boolean } {
  if (!forecast || forecast.scenarios.length === 0) {
    const content = contentFromActuals(actuals, defaults, horizon);
    // PS déjà réels pour des mois après la clôture (Revenue MTD), dans chaque scénario par défaut.
    for (const scenario of defaults) {
      for (const identity of realFuture?.ps ?? []) {
        for (const [month, amount] of identity.values) {
          content.ps.push({
            scenarioKey: scenario.key,
            client: identity.client,
            projectCode: identity.projectCode,
            projectName: identity.projectName,
            product: identity.product,
            month,
            amount: amount.toFixed(2),
            vatPercent: identity.vatPercent,
            source: "fact_revenue",
            sourceSheet: "Fact_Revenue",
            sourceCell: null,
          });
        }
      }
    }
    return { content, usedForecast: false };
  }
  const closing = actuals.closingMonth;
  const scenarios = forecast.scenarios.map((s) => s.scenario);
  const base = contentFromActuals(actuals, scenarios, horizon);
  const lines: ContentLine[] = [];
  const ps: ContentPs[] = base.ps.filter((row) => row.month <= closing);
  const forecastMonths = monthRange(addMonths(closing, 1), horizon.end);
  for (const scenarioEntry of forecast.scenarios) {
    // MRR d'un mois futur = MRR RÉEL déjà présent pour ce mois (factures Pennylane / Legacy, accruals)
    // + lignes de prévision générées, comme la somme de la colonne MRR de Fact_Revenue dans Power BI.
    const entry = {
      ...scenarioEntry,
      licensing: mergeIdentities(scenarioEntry.licensing, realFuture?.licensing ?? null),
      // Même règle « toutes sources » pour les PS : Revenue MTD réel déjà présent + prévision.
      ps: mergeIdentities(scenarioEntry.ps, realFuture?.ps ?? null),
    };
    const key = entry.scenario.key;
    const own = base.lines.filter((l) => l.scenarioKey === key);
    const byKey = new Map(own.map((l) => [identityKeyOf(l.projectCode, l.product, l.client), l] as const));
    const byCodeProduct = new Map<string, ContentLine[]>();
    for (const l of own) {
      const k = `${norm(l.projectCode)}\u0000${norm(l.product)}`;
      byCodeProduct.set(k, [...(byCodeProduct.get(k) ?? []), l]);
    }
    // Prévision par ligne finale (ligne réelle prolongée ou ligne créée par la prévision).
    const targets = new Map<ContentLine, Map<IsoMonth, Dec>>();
    const created: ContentLine[] = [];
    const monthsWithForecast = new Set<IsoMonth>();
    for (const identity of entry.licensing) {
      let target = byKey.get(identity.key);
      if (!target) {
        const candidates =
          byCodeProduct.get(`${norm(identity.projectCode)}\u0000${norm(identity.product)}`) ?? [];
        if (candidates.length === 1) target = candidates[0];
      }
      if (!target) {
        target = {
          scenarioKey: key,
          client: identity.client,
          projectCode: identity.projectCode,
          projectName: identity.projectName,
          startDate: null,
          product: identity.product,
          frequency: identity.frequency,
          vatPercent: identity.vatPercent,
          origin: "fact_revenue",
          values: {},
        };
        created.push(target);
        byKey.set(identity.key, target);
      }
      const forecastValues = targets.get(target) ?? new Map<IsoMonth, Dec>();
      for (const [month, amount] of identity.values) {
        forecastValues.set(month, (forecastValues.get(month) ?? ZERO).plus(amount));
        monthsWithForecast.add(month);
      }
      targets.set(target, forecastValues);
    }
    for (const line of [...own, ...created]) {
      const forecastValues = targets.get(line);
      const values: Record<IsoMonth, string> = {};
      for (const [month, value] of Object.entries(line.values)) if (month <= closing) values[month] = value;
      let previous = new D(values[closing] ?? "0");
      for (const month of forecastMonths) {
        const value = monthsWithForecast.has(month) ? (forecastValues?.get(month) ?? ZERO) : previous;
        if (!value.eq(0)) values[month] = value.toFixed(2);
        previous = value;
      }
      lines.push({ ...line, values });
    }
    // PS des mois futurs : Revenue MTD réel déjà présent + prévision (les PS ≤ clôture viennent du réel).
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
