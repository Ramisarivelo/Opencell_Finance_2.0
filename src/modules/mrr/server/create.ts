import { addMonths } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import type { Db } from "@/lib/db";
import { loadFactForecast } from "@/lib/integrations/powerbi/fact-forecast";
import { loadFactRevenueRows } from "@/lib/integrations/powerbi/fact-revenue";
import { type AlignReport, alignActuals, defaultHorizon, deriveActuals } from "../engine/actuals";
import {
  contentFromFacts,
  deriveForecast,
  type ForecastReport,
  horizonForForecast,
} from "../engine/forecast-facts";
import { MAX_HORIZON_SPAN_YEARS } from "../engine/horizon";
import { DEFAULT_SCENARIOS, type MrrContent } from "../engine/model";
import type { ReconciliationReport } from "../engine/reconcile";
import { capNotices, maxTotalMrr, type SanityWarning, sanityNotices, sanityWarnings } from "../engine/sanity";
import { type Lang, mrrT } from "../i18n";
import type { JournalMsg } from "../journal-text";
import { createMrr } from "./repository";
import { getForecastSources } from "./settings";

/**
 * Création d'un brouillon MRR à partir d'un contenu importé ou de Power BI. Fonction UNIQUE, utilisée
 * par l'action de l'écran /mrr et par le script `seed-versions` :
 *
 *   classeur lu → alignement des mois réels sur Fact_Revenue (si un instantané existe) → création.
 *
 * RÈGLE : les mois réels (≤ clôture) viennent toujours de Fact_Revenue, même après l'import d'un
 * classeur. Sans instantané, les mois réels du classeur sont conservés, avec un avertissement, jusqu'à
 * l'actualisation de Fact_Revenue (action « Aligner sur Fact_Revenue » du brouillon).
 */

const DEFAULT_IMPORT_SUMMARY = "Import du classeur";

export type CreatedMrr = {
  mrrId: string;
  versionId: string;
  number: number;
  /** Mois réels alignés sur Fact_Revenue ? */
  aligned: boolean;
  alignReport: AlignReport | null;
  warnings: string[];
  /** Contrôles de vraisemblance (jamais bloquants), déjà repris dans `warnings`. */
  sanity: SanityWarning[];
};

/** Un instantané n'est exploitable pour le MRR que s'il porte des valeurs de la colonne MRR. */
function hasMrrData(facts: { lines: { mrr?: string | null }[] }): boolean {
  return facts.lines.some((line) => line.mrr !== null && line.mrr !== undefined);
}

/** Un instantané n'est exploitable pour les PS que s'il porte des valeurs de la colonne Revenue MTD. */
function hasRevenueMtdData(facts: {
  snapshot: { hasRevenueMtdColumn?: boolean } | null;
  lines: { revenueMtd?: string | null }[];
}): boolean {
  return (
    facts.snapshot?.hasRevenueMtdColumn ??
    facts.lines.some((line) => line.revenueMtd !== null && line.revenueMtd !== undefined)
  );
}

export async function createMrrFromImport(
  db: Db,
  input: {
    content: MrrContent;
    closingMonth: string;
    label?: string | null;
    actor: string;
    summary?: string;
    reconciliation?: ReconciliationReport | null;
    lang?: Lang;
  },
): Promise<CreatedMrr> {
  const lang = input.lang ?? "fr";
  const t = mrrT(lang);
  const warnings: string[] = [];
  const facts = await loadFactRevenueRows(db);
  let content = input.content;
  let alignReport: AlignReport | null = null;
  let actualsSource: "fact_revenue" | "import" = "import";
  let summary = input.summary ?? DEFAULT_IMPORT_SUMMARY;
  // Le message structuré du journal ne décrit que le résumé par défaut (un résumé personnalisé reste tel quel).
  const standardSummary = summary === DEFAULT_IMPORT_SUMMARY;
  let msg: JournalMsg | null = null;
  if (facts.snapshot && !hasMrrData(facts)) {
    warnings.push(t("engine.create.noMrrWarning"));
    summary = `${summary} ; mois réels du classeur conservés (pas de MRR dans Fact_Revenue)`;
    msg = { code: "mrr.importKeptNoMrr" };
  } else if (facts.snapshot) {
    const actuals = deriveActuals(facts.lines, {
      closingMonth: input.closingMonth,
      fromMonth: input.content.horizon.start,
    });
    const aligned = alignActuals(input.content, actuals);
    content = aligned.content;
    alignReport = aligned.report;
    actualsSource = "fact_revenue";
    warnings.push(...alignmentNotices(aligned.report, lang));
    summary = `${summary} ; mois réels alignés sur Fact_Revenue`;
    msg = { code: "mrr.importAligned" };
  } else {
    warnings.push(t("engine.create.noSnapshotWarning"));
    summary = `${summary} ; mois réels du classeur conservés (pas d'instantané Fact_Revenue)`;
    msg = { code: "mrr.importKeptNoSnapshot" };
  }
  const sanity = sanityWarnings(content, {
    referenceMax: maxTotalMrr(input.content),
    referenceLabel: t("engine.create.refImported"),
    lang,
  });
  warnings.push(...capNotices(sanityNotices(sanity, lang), 8, lang));
  const created = await createMrr(db, {
    closingMonth: input.closingMonth,
    content,
    origin: "import",
    actualsSource,
    actor: input.actor,
    summary,
    msg: standardSummary ? msg : null,
    lang,
    label: input.label,
    detail: {
      align: alignReport,
      sanity,
      // Le rapprochement est conservé sans le détail mensuel complet (journal compact).
      reconciliation: input.reconciliation
        ? {
            comparedMonths: input.reconciliation.comparedMonths,
            matchingMonths: input.reconciliation.matchingMonths,
            closingMismatches: input.reconciliation.closingMismatches,
            differenceCount: input.reconciliation.differenceCount,
            categories: input.reconciliation.categories.map(({ category, count, amount }) => ({
              category,
              count,
              amount,
            })),
          }
        : null,
    },
  });
  return { ...created, aligned: alignReport !== null, alignReport, warnings, sanity };
}

export type FactsCreationReport = {
  actuals: unknown;
  forecast: ForecastReport | null;
  forecastSnapshot: { fetchedAt: string; rowCount: number } | null;
  warnings: string[];
  sanity: SanityWarning[];
};

/** Création « à partir de Power BI » : mois réels de Fact_Revenue + mois de prévision du modèle. */
export async function createMrrFromFacts(
  db: Db,
  input: { closingMonth: string; label?: string | null; actor: string; lang?: Lang },
): Promise<CreatedMrr & { report: FactsCreationReport }> {
  const lang = input.lang ?? "fr";
  const t = mrrT(lang);
  const facts = await loadFactRevenueRows(db);
  if (!facts.snapshot) throw new Error(t("engine.create.needSnapshot"));
  if (!hasMrrData(facts)) throw new Error(t("engine.create.noMrrError"));
  if (!hasRevenueMtdData(facts)) throw new Error(t("engine.create.noRevenueMtdError"));
  const forecastData = await loadFactForecast(db);
  if (forecastData.snapshot && !hasRevenueMtdData(forecastData)) {
    throw new Error(t("engine.create.noForecastRevenueMtdError"));
  }
  const sources = await getForecastSources(db);
  // Horizon prolongé aux années présentes dans les prévisions du modèle (sinon 2028 serait ignoré).
  const horizon = horizonForForecast(defaultHorizon(input.closingMonth), forecastData.lines, {
    closingMonth: input.closingMonth,
    sources,
    maxSpanYears: MAX_HORIZON_SPAN_YEARS,
  });
  const actuals = deriveActuals(facts.lines, { closingMonth: input.closingMonth, fromMonth: horizon.start });
  // MRR déjà réel pour les mois après la clôture (factures à période future, accruals) : s'ajoute à la prévision.
  const realFuture = deriveActuals(facts.lines, {
    closingMonth: horizon.end,
    fromMonth: addMonths(input.closingMonth, 1),
  });
  const warnings: string[] = [];
  const derivation = forecastData.snapshot
    ? deriveForecast(forecastData.lines, {
        closingMonth: input.closingMonth,
        horizon,
        sources,
      })
    : null;
  if (!forecastData.snapshot) {
    warnings.push(t("engine.create.forecastNotExtracted"));
  } else if (derivation && derivation.scenarios.length === 0) {
    warnings.push(t("engine.create.noForecastLines"));
  }
  warnings.push(...(forecastData.snapshot?.warnings ?? []));
  warnings.push(...(facts.snapshot.warnings ?? []));
  if (derivation && derivation.report.overlapCells > 0) {
    warnings.push(t("engine.create.overlapCells", { count: derivation.report.overlapCells }));
  }
  for (const scenario of derivation?.report.scenarios ?? []) {
    if (scenario.flatMonths.length > 0) {
      warnings.push(
        t("engine.create.flatMonths", {
          code: scenario.code,
          count: scenario.flatMonths.length,
          from: scenario.flatMonths[0],
          to: scenario.flatMonths[scenario.flatMonths.length - 1],
        }),
      );
    }
  }
  const { content, usedForecast } = contentFromFacts(
    actuals,
    derivation,
    DEFAULT_SCENARIOS,
    horizon,
    realFuture,
  );
  let actualPeak = new D(0);
  for (const month of new Set(actuals.licensing.flatMap((i) => [...i.values.keys()]))) {
    const total = actuals.licensing.reduce((acc, i) => acc.plus(i.values.get(month) ?? 0), new D(0));
    if (total.gt(actualPeak)) actualPeak = total;
  }
  const sanity = sanityWarnings(content, {
    referenceMax: actualPeak,
    referenceLabel: t("engine.create.refActualMax"),
    lang,
  });
  warnings.push(...capNotices(sanityNotices(sanity, lang), 8, lang));
  const report: FactsCreationReport = {
    actuals: actuals.report,
    forecast: usedForecast ? (derivation?.report ?? null) : null,
    forecastSnapshot: forecastData.snapshot
      ? { fetchedAt: forecastData.snapshot.fetchedAt, rowCount: forecastData.snapshot.rowCount }
      : null,
    warnings,
    sanity,
  };
  const created = await createMrr(db, {
    closingMonth: input.closingMonth,
    content,
    origin: "fact_revenue",
    actualsSource: "fact_revenue",
    actor: input.actor,
    summary: usedForecast
      ? "Initialisation depuis Power BI (Fact_Revenue réel + prévisions du modèle)"
      : "Initialisation depuis Fact_Revenue (prévision à plat)",
    msg: { code: usedForecast ? "mrr.createFactsForecast" : "mrr.createFactsFlat" },
    lang,
    label: input.label,
    detail: report,
  });
  return { ...created, aligned: true, alignReport: null, warnings, sanity, report };
}

/** Avis sur l'alignement : lignes du classeur absentes de Fact_Revenue et écarts de clôture par code. */
export function alignmentNotices(report: AlignReport, lang: Lang = "fr"): string[] {
  const t = mrrT(lang);
  const out: string[] = [];
  if (report.psKept) out.push(t("engine.create.noRevenueMtdWarning"));
  if (report.unmatchedLines > 0) {
    const top = (report.unmatched ?? [])
      .slice(0, 3)
      .map((u) => `${u.scenario} ${u.projectCode} (${u.fileActualSum})`)
      .join(", ");
    out.push(
      t("engine.create.alignUnmatched", {
        count: report.unmatchedLines,
        amount: report.unmatchedClosingAmount ?? "0.00",
        hasTop: top ? "yes" : "no",
        top,
      }),
    );
  }
  if ((report.boundaryCount ?? 0) > 0) {
    const top = (report.boundary ?? [])
      .slice(0, 3)
      .map((b) =>
        t("engine.create.alignBoundaryItem", {
          scenario: b.scenario,
          code: b.projectCode,
          file: b.fileClosing,
          actual: b.actualClosing,
        }),
      )
      .join(", ");
    out.push(t("engine.create.alignBoundary", { count: report.boundaryCount ?? 0, top }));
  }
  return out;
}
