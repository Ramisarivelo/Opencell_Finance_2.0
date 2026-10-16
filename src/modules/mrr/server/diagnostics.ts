import type { FactRevenueLine, FactRevenueStats } from "@/lib/contracts/fact-revenue";
import { addMonths, type IsoMonth, monthRange, todayParis } from "@/lib/core/dates";
import { D, type Dec, toDecimal, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import type { Db } from "@/lib/db";
import type { DiscoveryRow } from "@/lib/integrations/powerbi/fact-forecast";
import { loadFactForecast } from "@/lib/integrations/powerbi/fact-forecast";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { loadFactRevenueRows } from "@/lib/integrations/powerbi/fact-revenue";
import { classifyInvoice, defaultHorizon, deriveActuals } from "../engine/actuals";
import { buildCodeSeries, type DaxClass } from "../engine/codes";
import { contentFromFacts, deriveForecast, type ForecastReport } from "../engine/forecast-facts";
import { DEFAULT_SCENARIOS } from "../engine/model";
import { toMrrLines } from "../engine/reconcile";
import { psYearTotals, psYearWarnings } from "../engine/sanity";
import { getForecastSources } from "./settings";

/**
 * Contrôle Fact_Revenue : agrégats calculés depuis les instantanés stockés (réel et prévision), pour
 * comparer rapidement avec Power BI. Aucune donnée n'est dérivée des montants : seule la colonne MRR compte.
 */

export type MonthlyCell = {
  origin: "Réel" | "Prévision";
  source: string;
  transType: string;
  scenario: string;
  code: string;
  category: string;
  subCategory: string;
  month: string;
  rows: number;
  mrr: string;
  /** Σ de la colonne Revenue MTD (source des Professional Services). */
  revenueMtd: string;
};

const dash = (value: string | null | undefined) => (value?.trim() ? value.trim() : "—");

type Row = {
  origin: "Réel" | "Prévision";
  source: string | null;
  transType: string | null;
  scenario: string | null;
  code: string | null;
  category: string | null;
  subCategory: string | null;
  month: string | null;
  mrr: string | null;
  revenueMtd: string | null;
};

function asRows(real: FactRevenueLine[], forecast: FactForecastLine[]): Row[] {
  const out: Row[] = [];
  for (const l of real) {
    out.push({
      origin: "Réel",
      source: l.source,
      transType: l.transType ?? null,
      scenario: l.scenario,
      code: l.longCode ?? l.shortCode,
      category: l.revenueCategory,
      subCategory: l.revenueSubCategory,
      month: l.periodMonth ?? null,
      mrr: l.mrr ?? null,
      revenueMtd: l.revenueMtd ?? null,
    });
  }
  for (const l of forecast) {
    out.push({
      origin: "Prévision",
      source: l.source,
      transType: l.transType,
      scenario: l.scenario,
      code: l.longCode ?? l.shortCode,
      category: l.revenueCategory,
      subCategory: l.revenueSubCategory,
      month: l.periodMonth,
      mrr: l.mrr,
      revenueMtd: l.revenueMtd ?? null,
    });
  }
  return out;
}

/** Long code × Period × Scenario × sous-catégorie → Σ MRR (export CSV d'appui). */
export function buildMonthlyCells(real: FactRevenueLine[], forecast: FactForecastLine[]): MonthlyCell[] {
  const cells = new Map<string, MonthlyCell & { sum: Dec; sumPs: Dec }>();
  for (const r of asRows(real, forecast)) {
    const key = [
      r.origin,
      r.source,
      r.transType,
      r.scenario,
      r.code,
      r.category,
      r.subCategory,
      r.month,
    ].join("\u0000");
    let cell = cells.get(key);
    if (!cell) {
      cell = {
        origin: r.origin,
        source: dash(r.source),
        transType: dash(r.transType),
        scenario: dash(r.scenario),
        code: dash(r.code),
        category: dash(r.category),
        subCategory: dash(r.subCategory),
        month: r.month ?? "—",
        rows: 0,
        mrr: "0.00",
        revenueMtd: "0.00",
        sum: ZERO,
        sumPs: ZERO,
      };
      cells.set(key, cell);
    }
    cell.rows++;
    cell.sum = cell.sum.plus(toDecimal(r.mrr) ?? ZERO);
    cell.sumPs = cell.sumPs.plus(toDecimal(r.revenueMtd) ?? ZERO);
  }
  return [...cells.values()]
    .map(({ sum, sumPs, ...cell }) => ({ ...cell, mrr: sum.toFixed(2), revenueMtd: sumPs.toFixed(2) }))
    .sort((a, b) =>
      `${a.code}|${a.month}|${a.origin}|${a.scenario}`.localeCompare(
        `${b.code}|${b.month}|${b.origin}|${b.scenario}`,
      ),
    );
}

const csvCell = (value: string | number) => {
  const text = String(value);
  // Neutralise l'injection de formule dans un tableur (=, +, -, @).
  const safe = /^[=+@\t\r]/.test(text) ? `'${text}` : text;
  return /[";\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** CSV (séparateur « ; », décimale « . ») du tableau mensuel. */
export function monthlyCsv(cells: MonthlyCell[]): string {
  const header = [
    "Origine",
    "Source",
    "TransType",
    "Scenario",
    "Long code",
    "Categorie",
    "Sous-categorie",
    "Period",
    "Lignes",
    "MRR",
    "Revenue MTD",
  ];
  const lines = cells.map((c) =>
    [
      c.origin,
      c.source,
      c.transType,
      c.scenario,
      c.code,
      c.category,
      c.subCategory,
      c.month,
      c.rows,
      c.mrr,
      c.revenueMtd,
    ]
      .map(csvCell)
      .join(";"),
  );
  return `﻿${[header.join(";"), ...lines].join("\r\n")}\r\n`;
}

export type OriginRow = {
  origin: "Réel" | "Prévision";
  source: string;
  scenario: string;
  /** mois → lignes et Σ MRR */
  months: Map<string, { rows: number; mrr: Dec }>;
};

/**
 * Source × Scenario × Period : lignes et Σ MRR. Pour le réel, les statistiques d'extraction (avant
 * dédoublonnage) sont préférées : elles se comparent directement à une requête Power BI.
 */
export function originTable(
  real: FactRevenueLine[],
  forecast: FactForecastLine[],
  stats?: FactRevenueStats,
): OriginRow[] {
  const out = new Map<string, OriginRow>();
  const add = (
    origin: OriginRow["origin"],
    source: string | null,
    scenario: string | null,
    month: string | null,
    rows: number,
    mrr: Dec,
  ) => {
    const key = `${origin}\u0000${dash(source)}\u0000${dash(scenario)}`;
    const row = out.get(key) ?? { origin, source: dash(source), scenario: dash(scenario), months: new Map() };
    const m = month ?? "—";
    const cell = row.months.get(m) ?? { rows: 0, mrr: ZERO };
    cell.rows += rows;
    cell.mrr = cell.mrr.plus(mrr);
    row.months.set(m, cell);
    out.set(key, row);
  };
  if (stats && stats.rawCells.length > 0) {
    for (const c of stats.rawCells)
      add("Réel", c.source, c.scenario, c.month, c.rows, toDecimal(c.mrr) ?? ZERO);
  } else {
    for (const l of real)
      add("Réel", l.source, l.scenario, l.periodMonth ?? null, 1, toDecimal(l.mrr) ?? ZERO);
  }
  for (const l of forecast)
    add("Prévision", l.source, l.scenario, l.periodMonth, 1, toDecimal(l.mrr) ?? ZERO);
  return [...out.values()].sort((a, b) =>
    `${a.origin}${a.source}${a.scenario}`.localeCompare(`${b.origin}${b.source}${b.scenario}`),
  );
}

function tally(values: (string | null | undefined)[]): { value: string; rows: number }[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(dash(v), (counts.get(dash(v)) ?? 0) + 1);
  return [...counts.entries()].map(([value, rows]) => ({ value, rows })).sort((a, b) => b.rows - a.rows);
}

export type Quality = {
  realRows: number;
  forecastRows: number;
  realEmptyMrr: number;
  forecastEmptyMrr: number;
  realUnreadableMrr: number;
  realUnreadablePeriod: number;
  /** Doublons exacts écartés à l'extraction (même facture, ligne, période, code, MRR). */
  collapsed: number;
  /** Groupes (facture, ligne, période) encore présents plusieurs fois après dédoublonnage. */
  duplicateGroups: number;
  duplicateRows: number;
  duplicateExamples: { invoiceId: string; invoiceLineId: string; month: string; rows: number; mrr: string }[];
  /** Σ MRR du réel pour le mois de clôture proposé, avec et sans doublons (aide au diagnostic). */
  forecastDuplicateGroups: number;
};

export function computeQuality(
  real: FactRevenueLine[],
  forecast: FactForecastLine[],
  stats?: FactRevenueStats,
): Quality {
  const groups = new Map<
    string,
    { invoiceId: string; invoiceLineId: string; month: string; rows: number; sum: Dec }
  >();
  for (const l of real) {
    const key = `${l.invoiceId}\u0000${l.invoiceLineId}\u0000${l.periodMonth ?? l.period ?? ""}`;
    const g = groups.get(key) ?? {
      invoiceId: l.invoiceId,
      invoiceLineId: l.invoiceLineId,
      month: l.periodMonth ?? "—",
      rows: 0,
      sum: ZERO,
    };
    g.rows++;
    g.sum = g.sum.plus(toDecimal(l.mrr) ?? ZERO);
    groups.set(key, g);
  }
  const dupes = [...groups.values()].filter((g) => g.rows > 1);
  const fKeys = new Map<string, number>();
  for (const l of forecast) {
    const key = [
      l.source,
      l.transType,
      l.scenario,
      l.longCode,
      l.endCustomer,
      l.revenueSubCategory,
      l.periodMonth,
      l.mrr,
    ].join("\u0000");
    fKeys.set(key, (fKeys.get(key) ?? 0) + 1);
  }
  return {
    realRows: real.length,
    forecastRows: forecast.length,
    realEmptyMrr: stats ? stats.emptyMrr : real.filter((l) => l.mrr === null || l.mrr === undefined).length,
    forecastEmptyMrr: forecast.filter((l) => l.mrr === null).length,
    realUnreadableMrr: stats?.unreadableMrr ?? 0,
    realUnreadablePeriod: stats?.unreadablePeriod ?? real.filter((l) => !l.periodMonth).length,
    collapsed: stats?.collapsed ?? 0,
    duplicateGroups: dupes.length,
    duplicateRows: dupes.reduce((acc, g) => acc + g.rows, 0),
    duplicateExamples: dupes
      .sort((a, b) => b.rows - a.rows)
      .slice(0, 8)
      .map((g) => ({
        invoiceId: g.invoiceId,
        invoiceLineId: g.invoiceLineId,
        month: g.month,
        rows: g.rows,
        mrr: g.sum.toFixed(2),
      })),
    forecastDuplicateGroups: [...fKeys.values()].filter((n) => n > 1).length,
  };
}

export type CodeLookupScenario = {
  key: string;
  label: string;
  months: IsoMonth[];
  /** MRR du code par mois (réel ≤ clôture, prévision au-delà). */
  total: string[];
  types: DaxClass[];
  delta: string[];
  products: { product: string; values: string[] }[];
};

export type CodeLookup = {
  code: string;
  projectName: string | null;
  scenarios: CodeLookupScenario[];
  /** MRR réel brut (colonne MRR, une fois par ligne) par sous-catégorie et mois, tous mois confondus. */
  realRaw: { product: string; values: Record<string, string> }[];
};

/**
 * Détail d'un code projet tel que l'application le lirait : réel ≤ clôture, prévision au-delà, par
 * scénario, avec le mouvement détecté chaque mois (règle DAX).
 */
export function lookupCodes(
  real: FactRevenueLine[],
  forecast: FactForecastLine[],
  query: string,
  closingMonth: IsoMonth,
  sources: string[] | null,
): { matches: string[]; lookups: CodeLookup[]; forecastReport: ForecastReport | null } {
  const needle = norm(query);
  if (!needle) return { matches: [], lookups: [], forecastReport: null };
  const codes = new Map<string, string>();
  for (const l of [...real, ...forecast]) {
    const code = (l.longCode ?? l.shortCode ?? "").trim();
    if (code && norm(code).includes(needle)) codes.set(norm(code), code);
  }
  const matches = [...codes.values()].sort();
  const shown = [...codes.keys()].slice(0, 5);
  const horizonDefault = defaultHorizon(closingMonth);
  const horizon = {
    start:
      addMonths(closingMonth, -13) > horizonDefault.start
        ? horizonDefault.start
        : addMonths(closingMonth, -13),
    end: addMonths(closingMonth, 6),
  };
  const actuals = deriveActuals(real, { closingMonth, fromMonth: horizon.start });
  const realFuture = deriveActuals(real, {
    closingMonth: horizon.end,
    fromMonth: addMonths(closingMonth, 1),
  });
  const derivation = forecast.length ? deriveForecast(forecast, { closingMonth, horizon, sources }) : null;
  const { content } = contentFromFacts(actuals, derivation, DEFAULT_SCENARIOS, horizon, realFuture);
  const months = monthRange(horizon.start, horizon.end);
  const lines = toMrrLines(content);
  const lookups: CodeLookup[] = shown.map((key) => {
    const codeLines = lines.filter((l) => norm(l.projectCode) === key);
    const scenarios: CodeLookupScenario[] = content.scenarios.map((scenario) => {
      const own = codeLines.filter((l) => l.scenarioId === scenario.key);
      const series = buildCodeSeries(own, months)[0];
      const byProduct = new Map<string, Dec[]>();
      for (const l of own) {
        const values = byProduct.get(l.product) ?? months.map(() => ZERO);
        months.forEach((m, i) => {
          if (l.values[m]) values[i] = values[i].plus(l.values[m]);
        });
        byProduct.set(l.product, values);
      }
      return {
        key: scenario.key,
        label: scenario.label,
        months,
        total: months.map((_, i) => (series ? series.mrr[i] : ZERO).toFixed(2)),
        types: months.map((_, i) => series?.types[i] ?? "No MRR"),
        delta: months.map((_, i) => (series ? series.delta[i] : ZERO).toFixed(2)),
        products: [...byProduct.entries()].map(([product, values]) => ({
          product,
          values: values.map((v) => v.toFixed(2)),
        })),
      };
    });
    const raw = new Map<string, Record<string, string>>();
    for (const l of real) {
      if (norm(l.longCode ?? l.shortCode ?? "") !== key || !l.periodMonth) continue;
      const mrr = toDecimal(l.mrr);
      if (!mrr) continue;
      const product = dash(l.revenueSubCategory);
      const entry = raw.get(product) ?? {};
      entry[l.periodMonth] = new D(entry[l.periodMonth] ?? 0).plus(mrr).toFixed(2);
      raw.set(product, entry);
    }
    return {
      code: codes.get(key) ?? key,
      projectName: codeLines.find((l) => l.projectName)?.projectName ?? null,
      scenarios,
      realRaw: [...raw.entries()].map(([product, values]) => ({ product, values })),
    };
  });
  return { matches, lookups, forecastReport: derivation?.report ?? null };
}

export type PsDiagnostics = {
  closing: IsoMonth;
  years: string[];
  /** PS tels que l'application les calcule (Revenue MTD, toutes sources), par scénario et par année. */
  scenarios: { key: string; label: string; totals: string[] }[];
  rawYears: string[];
  /** Σ brute de Revenue MTD par origine × Source × Revenue category × année (comparable à la requête DAX). */
  byCategory: {
    origin: "Réel" | "Prévision";
    source: string;
    category: string;
    ps: boolean;
    totals: string[];
  }[];
  warnings: string[];
  /** Aucune valeur Revenue MTD : instantanés à actualiser. */
  missing: boolean;
};

/**
 * Totaux de Professional Services par année et par scénario, calculés comme à la création du MRR
 * (réel ≤ clôture, réel déjà présent + prévision au-delà), et Σ brute de Revenue MTD par catégorie pour
 * les comparer avec Power BI.
 */
export function psDiagnostics(
  real: FactRevenueLine[],
  forecast: FactForecastLine[],
  closingMonth: IsoMonth,
  sources: string[] | null,
): PsDiagnostics {
  const horizon = defaultHorizon(closingMonth);
  const missing = ![...real, ...forecast].some((l) => l.revenueMtd !== null && l.revenueMtd !== undefined);
  const years = [...new Set(monthRange(horizon.start, horizon.end).map((m) => m.slice(0, 4)))];
  let scenarios: PsDiagnostics["scenarios"] = [];
  let warnings: string[] = [];
  if (!missing) {
    const actuals = deriveActuals(real, { closingMonth, fromMonth: horizon.start });
    const realFuture = deriveActuals(real, {
      closingMonth: horizon.end,
      fromMonth: addMonths(closingMonth, 1),
    });
    const derivation = forecast.length ? deriveForecast(forecast, { closingMonth, horizon, sources }) : null;
    const { content } = contentFromFacts(actuals, derivation, DEFAULT_SCENARIOS, horizon, realFuture);
    const totals = psYearTotals(content);
    scenarios = content.scenarios.map((s) => ({
      key: s.key,
      label: s.label,
      totals: years.map((y) => (totals.get(s.key)?.get(y) ?? ZERO).toFixed(2)),
    }));
    warnings = psYearWarnings(content).map((w) => w.message);
  }
  const rawYears = [
    ...new Set(
      [...real, ...forecast].map((l) => l.periodMonth?.slice(0, 4)).filter((y): y is string => !!y),
    ),
  ].sort();
  const groups = new Map<string, PsDiagnostics["byCategory"][number] & { sums: Dec[] }>();
  for (const r of asRows(real, forecast)) {
    const revenue = toDecimal(r.revenueMtd);
    const year = r.month?.slice(0, 4);
    if (!revenue || !year) continue;
    const index = rawYears.indexOf(year);
    if (index < 0) continue;
    const key = `${r.origin}\u0000${dash(r.source)}\u0000${dash(r.category)}`;
    const group = groups.get(key) ?? {
      origin: r.origin,
      source: dash(r.source),
      category: dash(r.category),
      ps: classifyInvoice({ revenueCategory: r.category, revenueSubCategory: r.subCategory }) === "ps",
      totals: [],
      sums: rawYears.map(() => ZERO),
    };
    group.sums[index] = group.sums[index].plus(revenue);
    groups.set(key, group);
  }
  const byCategory = [...groups.values()]
    .map(({ sums, ...g }) => ({ ...g, totals: sums.map((s) => s.toFixed(2)) }))
    .sort((a, b) =>
      `${a.origin}${a.category}${a.source}`.localeCompare(`${b.origin}${b.category}${b.source}`, "fr"),
    );
  return { closing: closingMonth, years, scenarios, rawYears, byCategory, warnings, missing };
}

export type FactDiagnostics = {
  real: {
    snapshot: {
      fetchedAt: string;
      fetchedBy: string;
      rowCount: number;
      hasMrrColumn: boolean;
      warnings: string[];
    } | null;
    sources: { value: string; rows: number }[];
    transTypes: { value: string; rows: number }[];
    scenarios: { value: string; rows: number }[];
  };
  forecast: {
    snapshot: {
      fetchedAt: string;
      fetchedBy: string;
      rowCount: number;
      hasMrrColumn: boolean;
      warnings: string[];
    } | null;
    sources: { value: string; rows: number }[];
    transTypes: { value: string; rows: number }[];
    scenarios: { value: string; rows: number }[];
    discovery: DiscoveryRow[];
    /** Source / TransType avec lignes et Σ MRR (pour choisir les sources retenues). */
    origins: { source: string; transType: string; rows: number; mrr: string }[];
    selectedSources: string[] | null;
  };
  table: OriginRow[];
  ps: PsDiagnostics;
  quality: Quality;
  real_: FactRevenueLine[];
  forecast_: FactForecastLine[];
};

/** Charge les deux instantanés et prépare le panneau « Contrôle Fact_Revenue ». */
export async function loadDiagnostics(
  db: Db,
  closingMonth: IsoMonth = addMonths(todayParis().slice(0, 7), -1),
): Promise<FactDiagnostics> {
  const [realData, forecastData, selectedSources] = await Promise.all([
    loadFactRevenueRows(db),
    loadFactForecast(db),
    getForecastSources(db),
  ]);
  const origins = new Map<string, { source: string; transType: string; rows: number; mrr: Dec }>();
  for (const l of forecastData.lines) {
    const key = `${dash(l.source)}\u0000${dash(l.transType)}`;
    const o = origins.get(key) ?? {
      source: dash(l.source),
      transType: dash(l.transType),
      rows: 0,
      mrr: ZERO,
    };
    o.rows++;
    o.mrr = o.mrr.plus(toDecimal(l.mrr) ?? ZERO);
    origins.set(key, o);
  }
  const stats = realData.snapshot?.stats;
  return {
    real: {
      snapshot: realData.snapshot
        ? {
            fetchedAt: realData.snapshot.fetchedAt,
            fetchedBy: realData.snapshot.fetchedBy,
            rowCount: realData.snapshot.rowCount,
            hasMrrColumn: realData.snapshot.hasMrrColumn ?? false,
            warnings: realData.snapshot.warnings ?? [],
          }
        : null,
      sources: tally(realData.lines.map((l) => l.source)),
      transTypes: tally(realData.lines.map((l) => l.transType)),
      scenarios: tally(realData.lines.map((l) => l.scenario)),
    },
    forecast: {
      snapshot: forecastData.snapshot
        ? {
            fetchedAt: forecastData.snapshot.fetchedAt,
            fetchedBy: forecastData.snapshot.fetchedBy,
            rowCount: forecastData.snapshot.rowCount,
            hasMrrColumn: forecastData.snapshot.hasMrrColumn,
            warnings: forecastData.snapshot.warnings,
          }
        : null,
      sources: tally(forecastData.lines.map((l) => l.source)),
      transTypes: tally(forecastData.lines.map((l) => l.transType)),
      scenarios: tally(forecastData.lines.map((l) => l.scenario)),
      discovery: forecastData.snapshot?.discovery ?? [],
      origins: [...origins.values()]
        .map((o) => ({ source: o.source, transType: o.transType, rows: o.rows, mrr: o.mrr.toFixed(2) }))
        .sort((a, b) => b.rows - a.rows),
      selectedSources,
    },
    table: originTable(realData.lines, forecastData.lines, stats),
    ps: psDiagnostics(realData.lines, forecastData.lines, closingMonth, selectedSources),
    quality: computeQuality(realData.lines, forecastData.lines, stats),
    real_: realData.lines,
    forecast_: forecastData.lines,
  };
}
