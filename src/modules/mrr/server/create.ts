import type { Db } from "@/lib/db";
import { loadFactForecast } from "@/lib/integrations/powerbi/fact-forecast";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { type AlignReport, alignActuals, defaultHorizon, deriveActuals } from "../engine/actuals";
import { contentFromFacts, deriveForecast, type ForecastReport } from "../engine/forecast-facts";
import { DEFAULT_SCENARIOS, type MrrContent } from "../engine/model";
import type { ReconciliationReport } from "../engine/reconcile";
import { createMrr } from "./repository";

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
};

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
  const facts = await loadFactRevenue(db);
  let content = input.content;
  let alignReport: AlignReport | null = null;
  let actualsSource: "fact_revenue" | "import" = "import";
  let summary = input.summary ?? "Import du classeur";
  if (facts.snapshot) {
    const actuals = deriveActuals(facts.lines, {
      closingMonth: input.closingMonth,
      fromMonth: input.content.horizon.start,
    });
    const aligned = alignActuals(input.content, actuals);
    content = aligned.content;
    alignReport = aligned.report;
    actualsSource = "fact_revenue";
    summary = `${summary} ; mois réels alignés sur Fact_Revenue`;
  } else {
    warnings.push(NO_SNAPSHOT_WARNING);
    summary = `${summary} ; mois réels du classeur conservés (pas d'instantané Fact_Revenue)`;
  }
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
  return { ...created, aligned: alignReport !== null, alignReport, warnings };
}

export type FactsCreationReport = {
  actuals: unknown;
  forecast: ForecastReport | null;
  forecastSnapshot: { fetchedAt: string; rowCount: number } | null;
  warnings: string[];
};

/** Création « à partir de Power BI » : mois réels de Fact_Revenue + mois de prévision du modèle. */
export async function createMrrFromFacts(
  db: Db,
  input: { closingMonth: string; label?: string | null; actor: string },
): Promise<CreatedMrr & { report: FactsCreationReport }> {
  const facts = await loadFactRevenue(db);
  if (!facts.snapshot) {
    throw new Error("Actualisez Fact_Revenue depuis Sources de données avant d'initialiser les mois réels.");
  }
  const horizon = defaultHorizon(input.closingMonth);
  const actuals = deriveActuals(facts.lines, { closingMonth: input.closingMonth, fromMonth: horizon.start });
  const forecastData = await loadFactForecast(db);
  const warnings: string[] = [];
  const derivation = forecastData.snapshot
    ? deriveForecast(forecastData.lines, { closingMonth: input.closingMonth, horizon })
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
  const { content, usedForecast } = contentFromFacts(actuals, derivation, DEFAULT_SCENARIOS, horizon);
  const report: FactsCreationReport = {
    actuals: actuals.report,
    forecast: usedForecast ? (derivation?.report ?? null) : null,
    forecastSnapshot: forecastData.snapshot
      ? { fetchedAt: forecastData.snapshot.fetchedAt, rowCount: forecastData.snapshot.rowCount }
      : null,
    warnings,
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
  return { ...created, aligned: true, alignReport: null, warnings, report };
}
