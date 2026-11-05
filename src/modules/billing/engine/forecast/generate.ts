import type { BillingSource, SourceIssue } from "@/lib/contracts/billing-source";
import type { IsoMonth } from "@/lib/core/dates";
import { sum } from "@/lib/core/money";
import type { InvoiceReference } from "../reference/invoice-reference";
import type { ManualCompletion } from "../reference/manual";
import { orderedScenarios } from "../scenarios";
import { generateScenario } from "./engine";
import { scenariosFromSource } from "./model";
import type { Decision, DecisionStatus, ForecastRow, SourceRef } from "./types";

/**
 * Point d'entrée de la génération (port de `forecast_generator.generate_forecast`).
 *
 * Mode HT (`allowIncomplete`) : les lignes READY et INCOMPLETE sont publiées, les
 * absences restent signalées. Mode strict : seules les lignes READY sont publiées et
 * le résultat n'est complet que si aucune décision n'est INCOMPLETE ou BLOCKED.
 */

export const LEGACY_SCENARIOS = ["BC", "MC", "WC"] as const;
const SETTLED = new Set<DecisionStatus>(["READY", "NOT_DUE", "NO_AMOUNT"]);

export type GeneratedIssue = SourceIssue & {
  sourceRefs?: SourceRef[];
  count?: number;
  locations?: { row: number | null; cell: string | null }[];
};

export type ScenarioSummary = {
  decisions: number;
  statusCounts: Partial<Record<DecisionStatus, number>>;
  generatedRows: number;
  totalExVat: string;
  complete: boolean;
};

export type ForecastResult = {
  codes: string[];
  forecasts: Record<string, ForecastRow[]>;
  decisions: Decision[];
  errors: GeneratedIssue[];
  warnings: GeneratedIssue[];
  /** Informations (ancrages déduits des factures…) : n'affectent pas les statuts. */
  infos: GeneratedIssue[];
  metadata: {
    inputValid: boolean;
    complete: boolean;
    generatedRows: number;
    scenarios: Record<string, ScenarioSummary>;
    publicationMode: "ht" | "strict";
    closingMonth: IsoMonth | null;
    format: BillingSource["metadata"]["format"];
    sourceSha256: string | null;
    sourceName: string | null;
  };
};

function generatedIssue(
  code: string,
  message: string,
  severity: "ERROR" | "WARNING" | "INFO" = "ERROR",
  context: Partial<GeneratedIssue> = {},
): GeneratedIssue {
  return { code, message, severity, blocking: severity === "ERROR", ...context };
}

/** Mois de clôture forcé, sinon celui de la source ; `undefined` si illisible. */
export function resolveClosing(source: BillingSource, closing?: string | null): IsoMonth | null | undefined {
  const value =
    closing !== undefined && closing !== null && closing !== "" ? closing : source.metadata.closingMonth;
  if (value === null || value === undefined || value === "") return null;
  const match = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(String(value).trim());
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return undefined;
  return `${match[1]}-${match[2]}`;
}

export function generateForecast(
  source: BillingSource,
  options: {
    reference: InvoiceReference;
    manual?: Record<string, ManualCompletion>;
    closing?: string | null;
    allowIncomplete?: boolean;
    horizonEnd?: IsoMonth | null;
    /** Délai de paiement : médianes client/catégorie/globale, ou médiane globale pour tous. */
    paymentDelayMode?: "customer" | "global" | "model";
    /** Scénarios à générer (défaut : tous ceux de la source). */
    scenarios?: string[];
  },
): ForecastResult {
  const allowIncomplete = options.allowIncomplete ?? true;
  const format = source.metadata.format;
  // Les formats de référence exportent leurs scénarios présents ; l'ancien v2 garde BC, MC, WC.
  const wanted = options.scenarios ? new Set(options.scenarios.map((code) => code.toUpperCase())) : null;
  const available =
    format === "v6" || format === "mrr_module"
      ? orderedScenarios(source.metadata.scenarios ?? [])
      : [...LEGACY_SCENARIOS];
  const codes = wanted ? available.filter((code) => wanted.has(code.toUpperCase())) : available;
  const result: ForecastResult = {
    codes,
    forecasts: Object.fromEntries(codes.map((code) => [code, []])),
    decisions: [],
    errors: [],
    warnings: [],
    infos: [],
    metadata: {
      inputValid: false,
      complete: false,
      generatedRows: 0,
      scenarios: {},
      publicationMode: allowIncomplete ? "ht" : "strict",
      closingMonth: null,
      format,
      sourceSha256: source.metadata.sourceSha256 ?? null,
      sourceName: source.metadata.sourceName ?? null,
    },
  };
  result.warnings = [...source.warnings];
  if (source.errors.length || !source.metadata.valid) {
    // Les erreurs de la source se suffisent ; le message générique n'est ajouté que si la source
    // est marquée invalide sans en détailler la raison.
    result.errors = source.errors.length
      ? [...source.errors]
      : [generatedIssue("INVALID_INPUT", "La source MRR est invalide.", "ERROR", { params: {} })];
    return result;
  }
  if (!source.records.length) {
    result.warnings.push(generatedIssue("NO_DATA", "Aucune donnée à facturer.", "WARNING", { params: {} }));
    return result;
  }
  const closing = resolveClosing(source, options.closing);
  if (closing === undefined) {
    result.errors.push(
      generatedIssue("INVALID_CLOSING", `Mois de clôture illisible : ${options.closing}.`, "ERROR", {
        params: { value: String(options.closing ?? "") },
      }),
    );
    return result;
  }
  if (closing === null) {
    // Jamais deviné : sans clôture forcée ni lue dans la source, la génération est bloquée.
    result.errors.push(
      generatedIssue(
        "CLOSING_UNKNOWN",
        "Mois de clôture inconnu : le préciser (paramètre ou interface) avant la génération.",
        "ERROR",
        { params: {} },
      ),
    );
    return result;
  }
  result.metadata.inputValid = true;
  result.metadata.closingMonth = closing;
  if (!options.reference.invoiceLines) {
    result.warnings.push(
      generatedIssue(
        "FACT_REVENUE_MISSING",
        "Aucune facture Fact_Revenue disponible : TVA, client facturé, délais de paiement et reclassement " +
          "restent vides. Actualiser les factures avant de générer.",
        "WARNING",
        { params: {} },
      ),
    );
  }
  const publishable = new Set<DecisionStatus>(allowIncomplete ? ["READY", "INCOMPLETE"] : ["READY"]);
  const ctx = {
    reference: options.reference,
    manual: options.manual ?? {},
    allowIncomplete,
    paymentDelayMode: options.paymentDelayMode ?? "customer",
  };
  for (const [code, scenario] of scenariosFromSource(source)) {
    if (!codes.includes(code)) continue;
    const { rows, decisions, alerts } = generateScenario(scenario, closing, ctx, options.horizonEnd ?? null);
    const published = rows.filter((row) => publishable.has(row.status));
    result.forecasts[code] = published;
    result.decisions.push(...decisions);
    const counts: Partial<Record<DecisionStatus, number>> = {};
    for (const decision of decisions) counts[decision.status] = (counts[decision.status] ?? 0) + 1;
    const seen = new Set<string>();
    for (const decision of decisions) {
      for (const item of decision.issues) {
        if (seen.has(item.message)) continue;
        seen.add(item.message);
        const target = item.blocking ? result.errors : result.warnings;
        target.push(
          generatedIssue(item.code, item.message, item.severity, {
            scenario: code,
            sourceRefs: decision.sourceRefs,
            ...(item.params ? { params: item.params } : {}),
          }),
        );
      }
    }
    for (const item of alerts) {
      if (seen.has(item.message)) continue;
      seen.add(item.message);
      const target = item.blocking
        ? result.errors
        : item.severity === "INFO"
          ? result.infos
          : result.warnings;
      target.push(
        generatedIssue(item.code, item.message, item.severity, {
          scenario: code,
          ...(item.params ? { params: item.params } : {}),
        }),
      );
    }
    result.metadata.scenarios[code] = {
      decisions: decisions.length,
      statusCounts: counts,
      generatedRows: published.length,
      totalExVat: sum(published.map((row) => row.baseAmountExVat)).toFixed(2),
      complete: decisions.every((d) => SETTLED.has(d.status) || publishable.has(d.status)),
    };
  }
  for (const code of codes) {
    result.metadata.scenarios[code] ??= {
      decisions: 0,
      statusCounts: {},
      generatedRows: 0,
      totalExVat: "0.00",
      complete: false,
    };
  }
  result.metadata.generatedRows = codes.reduce((n, code) => n + (result.forecasts[code]?.length ?? 0), 0);
  // En v6 et module MRR, tous les scénarios présents sont requis ; l'ancien v2 exige BC et MC.
  const required = format === "v6" || format === "mrr_module" ? codes : ["BC", "MC"];
  result.metadata.complete =
    codes.length > 0 &&
    !result.errors.length &&
    required.every((code) => result.metadata.scenarios[code]?.complete);
  return result;
}
