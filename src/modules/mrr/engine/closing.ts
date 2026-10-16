import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { addMonths, type IsoMonth, monthRange } from "@/lib/core/dates";
import { D, ZERO } from "@/lib/core/money";
import { type AlignReport, alignActuals, defaultHorizon, deriveActuals, reframeContent } from "./actuals";
import { versionToContent } from "./content";
import { identityKey } from "./edit";
import type { Horizon, MrrContent, VersionData } from "./model";

/**
 * Changement du mois de clôture d'un brouillon.
 *
 * Règle (documentée dans l'interface) :
 * - clôture repoussée (nouveau mois > ancien) : les mois entre les deux deviennent RÉELS ; ils
 *   sont recalculés depuis Fact_Revenue (un instantané est nécessaire). Les valeurs prévisionnelles
 *   saisies sur ces mois sont REMPLACÉES par les factures (liste fournie avant confirmation, et
 *   conservée dans le journal) ; les PS prévisionnels de ces mois sont remplacés par les PS facturés ;
 * - clôture avancée (nouveau mois < ancien) : les mois entre les deux redeviennent PRÉVISIONNELS
 *   et modifiables, leurs valeurs actuelles sont conservées comme point de départ ;
 * - l'horizon est conservé s'il contient la nouvelle clôture, sinon prolongé (jamais raccourci
 *   avant l'ouverture) : les mois ajoutés prolongent la dernière valeur connue.
 */

export type OverwrittenValue = {
  scenario: string;
  client: string;
  projectCode: string;
  projectName: string | null;
  product: string;
  month: IsoMonth;
  before: string;
  after: string;
};

export type ClosingChangePlan = {
  from: IsoMonth;
  to: IsoMonth;
  direction: "later" | "earlier" | "same";
  horizon: Horizon;
  content: MrrContent;
  becomesActual: IsoMonth[];
  becomesForecast: IsoMonth[];
  /** Valeurs prévisionnelles saisies, remplacées par les factures (au plus 200 détaillées). */
  overwritten: OverwrittenValue[];
  overwrittenCount: number;
  psReplaced: number;
  addedLines: number;
  report: AlignReport | null;
};

export class ClosingChangeError extends Error {}

export function planClosingChange(
  data: VersionData,
  newClosing: IsoMonth,
  facts: FactRevenueLine[] | null,
): ClosingChangePlan {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(newClosing))
    throw new ClosingChangeError("Mois de clôture invalide.");
  const from = data.closingMonth;
  if (newClosing <= data.horizon.start) {
    throw new ClosingChangeError(
      `La clôture doit être postérieure au mois d'ouverture de l'horizon (${data.horizon.start}).`,
    );
  }
  let horizon = data.horizon;
  if (newClosing > horizon.end) horizon = { start: horizon.start, end: defaultHorizon(newClosing).end };
  let content = versionToContent(data);
  if (horizon !== data.horizon) content = reframeContent(content, horizon);
  const direction = newClosing === from ? "same" : newClosing > from ? "later" : "earlier";
  const plan: ClosingChangePlan = {
    from,
    to: newClosing,
    direction,
    horizon,
    content,
    becomesActual: [],
    becomesForecast: [],
    overwritten: [],
    overwrittenCount: 0,
    psReplaced: 0,
    addedLines: 0,
    report: null,
  };
  if (direction === "same") return plan;
  if (direction === "earlier") {
    plan.becomesForecast = monthRange(addMonths(newClosing, 1), from);
    return plan;
  }
  plan.becomesActual = monthRange(addMonths(from, 1), newClosing);
  if (!facts) {
    throw new ClosingChangeError(
      "Actualisez Fact_Revenue (Sources de données) : les nouveaux mois réels sont recalculés depuis les factures.",
    );
  }
  const actuals = deriveActuals(facts, { closingMonth: newClosing, fromMonth: horizon.start });
  if (actuals.report.noMrrData) {
    throw new ClosingChangeError(
      "Fact_Revenue ne contient aucune valeur de la colonne MRR : actualisez Fact_Revenue (Sources de données).",
    );
  }
  const aligned = alignActuals(content, actuals);
  const original = new Map(
    data.lines.map((line) => [`${line.scenarioId}|${identityKey(line)}`, line] as const),
  );
  const range = new Set(plan.becomesActual);
  const scenarioCode = new Map(data.scenarios.map((s) => [s.id, s.code]));
  for (const line of aligned.content.lines) {
    const before = original.get(`${line.scenarioKey}|${identityKey(line)}`);
    if (!before) continue;
    for (const month of range) {
      const was = new D(before.values[month] ?? "0");
      const now = new D(line.values[month] ?? "0");
      if (was.eq(now) || (was.eq(ZERO) && now.eq(ZERO))) continue;
      plan.overwrittenCount++;
      if (plan.overwritten.length < 200) {
        plan.overwritten.push({
          scenario: scenarioCode.get(line.scenarioKey) ?? line.scenarioKey,
          client: line.client,
          projectCode: line.projectCode,
          projectName: line.projectName ?? null,
          product: line.product,
          month,
          before: was.toFixed(2),
          after: now.toFixed(2),
        });
      }
    }
  }
  // PS prévisionnels des mois devenus réels qui ne sont pas confirmés à l'identique par les factures.
  const psKey = (row: {
    scenarioKey: string;
    client: string;
    projectCode: string | null;
    product: string | null;
    month: string;
    amount: string;
  }) =>
    [
      row.scenarioKey,
      identityKey({ client: row.client, projectCode: row.projectCode ?? "", product: row.product ?? "" }),
      row.month,
      new D(row.amount).toFixed(2),
    ].join("|");
  const factsPs = new Set(aligned.content.ps.map(psKey));
  plan.psReplaced = content.ps.filter((row) => range.has(row.month) && !factsPs.has(psKey(row))).length;
  plan.addedLines = aligned.report.addedLines;
  plan.report = aligned.report;
  plan.content = aligned.content;
  return plan;
}
