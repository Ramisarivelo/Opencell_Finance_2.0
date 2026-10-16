import { addMonths } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import type { Db } from "@/lib/db";
import { loadFactForecast } from "@/lib/integrations/powerbi/fact-forecast";
import { loadFactRevenueRows } from "@/lib/integrations/powerbi/fact-revenue";
import { type AlignReport, alignActuals, defaultHorizon, deriveActuals } from "../engine/actuals";
import { contentFromFacts, deriveForecast, type ForecastReport } from "../engine/forecast-facts";
import { DEFAULT_SCENARIOS, type MrrContent } from "../engine/model";
import type { ReconciliationReport } from "../engine/reconcile";
import { capNotices, maxTotalMrr, type SanityWarning, sanityNotices, sanityWarnings } from "../engine/sanity";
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

export const NO_MRR_WARNING =
  "L'instantané Fact_Revenue ne contient aucune valeur de la colonne MRR (colonne absente ou instantané antérieur à ce changement) : actualisez Fact_Revenue (Sources de données). Les mois réels du classeur sont conservés en attendant.";

/** Un instantané n'est exploitable pour le MRR que s'il porte des valeurs de la colonne MRR. */
function hasMrrData(facts: { lines: { mrr?: string | null }[] }): boolean {
  return facts.lines.some((line) => line.mrr !== null && line.mrr !== undefined);
}

export const NO_REVENUE_MTD_WARNING =
  "L'instantané Fact_Revenue ne contient aucune valeur de la colonne Revenue MTD (colonne absente ou instantané antérieur à ce changement) : les Professional Services ne peuvent pas en être déduits. Actualisez Fact_Revenue (Sources de données). Les PS réels du classeur sont conservés en attendant.";

export const NO_REVENUE_MTD_ERROR =
  "Fact_Revenue ne contient aucune valeur de la colonne Revenue MTD (instantané ancien ou colonne absente) : les Professional Services en dépendent, actualisez Fact_Revenue depuis Sources de données.";

export const NO_FORECAST_REVENUE_MTD_ERROR =
  "Les prévisions Power BI extraites n'ont pas de colonne Revenue MTD (instantané ancien ou colonne absente) : les Professional Services prévisionnels en dépendent, actualisez les prévisions Power BI depuis Sources de données.";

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

export const NO_SNAPSHOT_WARNING =
  "Aucun instantané Fact_Revenue : les mois réels du classeur sont conservés pour l'instant. Actualisez Fact_Revenue (Sources de données) puis utilisez « Aligner sur Fact_Revenue » sur ce brouillon : les mois réels doivent venir de Fact_Revenue.";

export async function createMrrFromImport(
  db: Db,
  input: {
    content: MrrContent;
    closingMonth: string;
    label?: string | null;
    actor: string;
    summary?: string;
    reconciliation?: ReconciliationReport | null;
  },
): Promise<CreatedMrr> {
  const warnings: string[] = [];
  const facts = await loadFactRevenueRows(db);
  let content = input.content;
  let alignReport: AlignReport | null = null;
  let actualsSource: "fact_revenue" | "import" = "import";
  let summary = input.summary ?? "Import du classeur";
  if (facts.snapshot && !hasMrrData(facts)) {
    warnings.push(NO_MRR_WARNING);
    summary = `${summary} ; mois réels du classeur conservés (pas de MRR dans Fact_Revenue)`;
  } else if (facts.snapshot) {
    const actuals = deriveActuals(facts.lines, {
      closingMonth: input.closingMonth,
      fromMonth: input.content.horizon.start,
    });
    const aligned = alignActuals(input.content, actuals);
    content = aligned.content;
    alignReport = aligned.report;
    actualsSource = "fact_revenue";
    warnings.push(...alignmentNotices(aligned.report));
    if (!hasRevenueMtdData(facts)) warnings.push(NO_REVENUE_MTD_WARNING);
    summary = `${summary} ; mois réels alignés sur Fact_Revenue`;
  } else {
    warnings.push(NO_SNAPSHOT_WARNING);
    summary = `${summary} ; mois réels du classeur conservés (pas d'instantané Fact_Revenue)`;
  }
  const sanity = sanityWarnings(content, {
    referenceMax: maxTotalMrr(input.content),
    referenceLabel: "classeur importé",
  });
  warnings.push(...capNotices(sanityNotices(sanity)));
  const created = await createMrr(db, {
    closingMonth: input.closingMonth,
    content,
    origin: "import",
    actualsSource,
    actor: input.actor,
    summary,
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
  input: { closingMonth: string; label?: string | null; actor: string },
): Promise<CreatedMrr & { report: FactsCreationReport }> {
  const facts = await loadFactRevenueRows(db);
  if (!facts.snapshot) {
    throw new Error("Actualisez Fact_Revenue depuis Sources de données avant d'initialiser les mois réels.");
  }
  if (!hasMrrData(facts)) {
    throw new Error(
      "Fact_Revenue ne contient aucune valeur de la colonne MRR (instantané ancien ou colonne absente) : actualisez Fact_Revenue depuis Sources de données.",
    );
  }
  if (!hasRevenueMtdData(facts)) throw new Error(NO_REVENUE_MTD_ERROR);
  const horizon = defaultHorizon(input.closingMonth);
  const actuals = deriveActuals(facts.lines, { closingMonth: input.closingMonth, fromMonth: horizon.start });
  // MRR déjà réel pour les mois après la clôture (factures à période future, accruals) : s'ajoute à la prévision.
  const realFuture = deriveActuals(facts.lines, {
    closingMonth: horizon.end,
    fromMonth: addMonths(input.closingMonth, 1),
  });
  const forecastData = await loadFactForecast(db);
  if (forecastData.snapshot && !hasRevenueMtdData(forecastData)) {
    throw new Error(NO_FORECAST_REVENUE_MTD_ERROR);
  }
  const warnings: string[] = [];
  const derivation = forecastData.snapshot
    ? deriveForecast(forecastData.lines, {
        closingMonth: input.closingMonth,
        horizon,
        sources: await getForecastSources(db),
      })
    : null;
  if (!forecastData.snapshot) {
    warnings.push(
      "Prévisions Power BI non extraites : seuls les mois réels sont chargés, la prévision est prolongée à plat. Utilisez « Actualiser les prévisions Power BI ».",
    );
  } else if (derivation && derivation.scenarios.length === 0) {
    warnings.push(
      "Aucune ligne prévisionnelle exploitable dans Fact_Revenue (voir la découverte des Source / Scenario) : prévision prolongée à plat.",
    );
  }
  warnings.push(...(forecastData.snapshot?.warnings ?? []));
  warnings.push(...(facts.snapshot.warnings ?? []));
  if (derivation && derivation.report.overlapCells > 0) {
    warnings.push(
      `Prévision : ${derivation.report.overlapCells} cellule(s) code × mois sont alimentées par plusieurs Source / TransType (risque de double compte). Voir Sources de données, Contrôle Fact_Revenue, et restreindre les sources retenues si besoin.`,
    );
  }
  for (const scenario of derivation?.report.scenarios ?? []) {
    if (scenario.flatMonths.length > 0) {
      warnings.push(
        `Prévision ${scenario.code} : ${scenario.flatMonths.length} mois de l'horizon sans ligne Power BI (${scenario.flatMonths[0]} → ${scenario.flatMonths[scenario.flatMonths.length - 1]}), prolongés à plat.`,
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
    referenceLabel: "maximum des mois réels",
  });
  warnings.push(...capNotices(sanityNotices(sanity)));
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
    label: input.label,
    detail: report,
  });
  return { ...created, aligned: true, alignReport: null, warnings, sanity, report };
}

/** Avis sur l'alignement : lignes du classeur absentes de Fact_Revenue et écarts de clôture par code. */
export function alignmentNotices(report: AlignReport): string[] {
  const out: string[] = [];
  if (report.unmatchedLines > 0) {
    const top = (report.unmatched ?? [])
      .slice(0, 3)
      .map((u) => `${u.scenario} ${u.projectCode} (${u.fileActualSum})`)
      .join(", ");
    out.push(
      `Alignement : ${report.unmatchedLines} ligne(s) du classeur sans MRR réel dans Fact_Revenue, mises à 0 sur les mois réels (MRR de clôture retiré : ${report.unmatchedClosingAmount ?? "0.00"})${top ? ` ; plus gros : ${top}` : ""}.`,
    );
  }
  if ((report.boundaryCount ?? 0) > 0) {
    const top = (report.boundary ?? [])
      .slice(0, 3)
      .map(
        (b) => `${b.scenario} ${b.projectCode} (classeur ${b.fileClosing} / Fact_Revenue ${b.actualClosing})`,
      )
      .join(", ");
    out.push(
      `Alignement : ${report.boundaryCount} code(s) dont le MRR de clôture diffère entre le classeur et Fact_Revenue ; la prévision du classeur est conservée, un mouvement apparaît donc le mois suivant la clôture. Plus gros écarts : ${top}.`,
    );
  }
  return out;
}
