import { type IsoMonth, monthRange } from "@/lib/core/dates";
import { frMonth } from "@/lib/core/format";
import { type Dec, ZERO } from "@/lib/core/money";
import { buildCodeSeries } from "./codes";
import type { MrrContent } from "./model";
import { toMrrLines } from "./reconcile";

/**
 * Contrôles de vraisemblance d'un MRR créé, importé ou actualisé. Ils ne bloquent rien mais ne sont
 * jamais silencieux : ils sont affichés à l'écran, journalisés avec la version et ajoutés au rapport.
 *
 *  - variation du MRR total d'un mois au suivant au-delà de ±20 % ;
 *  - mouvement d'un code (Upsell / New avec MRR précédent positif) supérieur à 3 fois son MRR précédent ;
 *  - nouveau code (depuis 0) représentant plus de 25 % du MRR total du mois précédent ;
 *  - MRR total supérieur à 3 fois le maximum de référence (classeur importé, version précédente, réel) ;
 *  - Professional Services d'une année pleine supérieurs à 3 fois ceux de l'année précédente.
 */

export type SanityWarning = {
  level: "warning" | "critical";
  code: "total_jump" | "code_jump" | "new_code_large" | "total_vs_reference" | "no_mrr_data" | "ps_jump";
  message: string;
  scenario?: string;
  month?: IsoMonth;
  projectCode?: string;
};

export const TOTAL_JUMP_RATIO = 0.2;
export const CODE_JUMP_RATIO = 3;
export const NEW_CODE_SHARE = 0.25;
export const REFERENCE_RATIO = 3;
export const PS_YEAR_RATIO = 3;

/** Σ des PS par scénario et par année civile (montants HT du contenu). */
export function psYearTotals(content: MrrContent): Map<string, Map<string, Dec>> {
  const out = new Map<string, Map<string, Dec>>();
  for (const row of content.ps) {
    const years = out.get(row.scenarioKey) ?? new Map<string, Dec>();
    const year = row.month.slice(0, 4);
    years.set(year, (years.get(year) ?? ZERO).plus(row.amount));
    out.set(row.scenarioKey, years);
  }
  return out;
}

/**
 * PS d'une année pleine supérieurs à 3 fois ceux de l'année précédente (pleine aussi : l'année de
 * l'ouverture de l'horizon, réduite à décembre, n'est jamais une référence). Signe d'un montant de contrat
 * répété à chaque période plutôt que d'un revenu mensuel.
 */
export function psYearWarnings(content: MrrContent): SanityWarning[] {
  const out: SanityWarning[] = [];
  const firstFullYear = Number(content.horizon.start.slice(0, 4)) + 1;
  for (const [scenarioKey, years] of psYearTotals(content)) {
    const label = content.scenarios.find((sc) => sc.key === scenarioKey)?.code ?? scenarioKey;
    for (const [year, total] of years) {
      const previous = years.get(String(Number(year) - 1));
      if (Number(year) - 1 < firstFullYear || !previous || previous.lte(0)) continue;
      if (total.gt(previous.times(PS_YEAR_RATIO))) {
        out.push({
          level: "warning",
          code: "ps_jump",
          scenario: label,
          message: `${label} · PS ${year} : ${fmtNumber(total)} contre ${fmtNumber(previous)} en ${Number(year) - 1} (plus de 3 fois). Comparer avec la somme de Revenue MTD dans Power BI (Contrôle Fact_Revenue).`,
        });
      }
    }
  }
  return out;
}

const MAX_PER_KIND = 8;
const fmtNumber = (value: Dec) =>
  new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(value.toNumber());
const pct = (value: Dec) => `${value.times(100).toFixed(0)} %`;

/** Maximum des MRR totaux mensuels (tous scénarios) d'un contenu, pour servir de référence. */
export function maxTotalMrr(content: MrrContent): Dec {
  const months = monthRange(content.horizon.start, content.horizon.end);
  let max = ZERO;
  for (const scenario of content.scenarios) {
    const series = buildCodeSeries(
      toMrrLines(content).filter((l) => l.scenarioId === scenario.key),
      months,
    );
    months.forEach((_, i) => {
      const total = series.reduce((acc, s) => acc.plus(s.mrr[i]), ZERO);
      if (total.gt(max)) max = total;
    });
  }
  return max;
}

export function sanityWarnings(
  content: MrrContent,
  options: { referenceMax?: Dec | null; referenceLabel?: string } = {},
): SanityWarning[] {
  const months = monthRange(content.horizon.start, content.horizon.end);
  const out: SanityWarning[] = [];
  const lines = toMrrLines(content);
  for (const scenario of content.scenarios) {
    const series = buildCodeSeries(
      lines.filter((l) => l.scenarioId === scenario.key),
      months,
    );
    if (series.length === 0) continue;
    const totals = months.map((_, i) => series.reduce((acc, s) => acc.plus(s.mrr[i]), ZERO));
    let jumps = 0;
    let jumpCount = 0;
    for (let i = 1; i < months.length; i++) {
      const prev = totals[i - 1];
      if (prev.lte(0)) continue;
      const change = totals[i].minus(prev).div(prev);
      if (change.abs().gt(TOTAL_JUMP_RATIO)) {
        jumpCount++;
        if (jumps++ < MAX_PER_KIND) {
          out.push({
            level: "warning",
            code: "total_jump",
            scenario: scenario.code,
            month: months[i],
            message: `${scenario.code} · ${frMonth(months[i], true)} : le MRR total passe de ${fmtNumber(prev)} à ${fmtNumber(totals[i])} (${change.gt(0) ? "+" : ""}${pct(change)}), au-delà de ±20 %.`,
          });
        }
      }
    }
    if (jumpCount > MAX_PER_KIND) {
      out.push({
        level: "warning",
        code: "total_jump",
        scenario: scenario.code,
        message: `${scenario.code} : ${jumpCount - MAX_PER_KIND} autre(s) mois avec une variation du MRR total supérieure à ±20 %.`,
      });
    }
    let codeJumps = 0;
    let codeJumpCount = 0;
    let newCodes = 0;
    for (const s of series) {
      for (let i = 1; i < months.length; i++) {
        const type = s.types[i];
        const prev = s.prev[i];
        const delta = s.delta[i];
        if (prev.gt(0) && (type === "Upsell" || type === "New") && delta.gt(prev.times(CODE_JUMP_RATIO))) {
          codeJumpCount++;
          if (codeJumps++ < MAX_PER_KIND) {
            out.push({
              level: "warning",
              code: "code_jump",
              scenario: scenario.code,
              month: months[i],
              projectCode: s.code,
              message: `${scenario.code} · ${frMonth(months[i], true)} · ${s.code} : ${type} de ${fmtNumber(delta)} pour un MRR précédent de ${fmtNumber(prev)} (plus de 3 fois).`,
            });
          }
        } else if (
          prev.eq(0) &&
          (type === "New" || type === "Reactivation") &&
          totals[i - 1].gt(0) &&
          s.mrr[i].gt(totals[i - 1].times(NEW_CODE_SHARE))
        ) {
          newCodes++;
          if (newCodes <= MAX_PER_KIND) {
            out.push({
              level: "warning",
              code: "new_code_large",
              scenario: scenario.code,
              month: months[i],
              projectCode: s.code,
              message: `${scenario.code} · ${frMonth(months[i], true)} · ${s.code} : ${type} de ${fmtNumber(s.mrr[i])}, plus de 25 % du MRR total du mois précédent (${fmtNumber(totals[i - 1])}).`,
            });
          }
        }
      }
    }
    if (codeJumpCount > MAX_PER_KIND) {
      out.push({
        level: "warning",
        code: "code_jump",
        scenario: scenario.code,
        message: `${scenario.code} : ${codeJumpCount - MAX_PER_KIND} autre(s) mouvement(s) de code supérieur(s) à 3 fois le MRR précédent.`,
      });
    }
    const reference = options.referenceMax;
    if (reference?.gt(0)) {
      const peak = totals.reduce((a, b) => (b.gt(a) ? b : a), ZERO);
      if (peak.gt(reference.times(REFERENCE_RATIO))) {
        out.push({
          level: "critical",
          code: "total_vs_reference",
          scenario: scenario.code,
          message: `${scenario.code} : le MRR total atteint ${fmtNumber(peak)}, plus de 3 fois le maximum de référence (${fmtNumber(reference)}${options.referenceLabel ? `, ${options.referenceLabel}` : ""}). Vérifier Fact_Revenue (Contrôle Fact_Revenue, Sources de données).`,
        });
      }
    }
  }
  out.push(...psYearWarnings(content));
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === "critical" ? -1 : 1));
}

/** Les mêmes messages, pour les avis affichés à l'utilisateur. */
export const sanityNotices = (warnings: SanityWarning[]): string[] =>
  warnings.map((w) => `${w.level === "critical" ? "ATTENTION" : "Contrôle"} : ${w.message}`);

/** Limite le nombre d'avis affichés (le détail complet reste dans le journal de la version). */
export function capNotices(notices: string[], max = 8): string[] {
  if (notices.length <= max) return notices;
  return [
    ...notices.slice(0, max),
    `Contrôle : ${notices.length - max} autre(s) avis de vraisemblance, détaillés dans le journal de la version.`,
  ];
}
