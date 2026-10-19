import { type IsoMonth, monthRange } from "@/lib/core/dates";
import { type Dec, ZERO } from "@/lib/core/money";
import { type Lang, mrrFormat, mrrT } from "../i18n";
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
export function psYearWarnings(content: MrrContent, lang: Lang = "fr"): SanityWarning[] {
  const t = mrrT(lang);
  const f = mrrFormat(lang);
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
          message: t("engine.sanity.psJump", {
            label,
            year,
            total: f.number(total, 0),
            previous: f.number(previous, 0),
            previousYear: Number(year) - 1,
          }),
        });
      }
    }
  }
  return out;
}

const MAX_PER_KIND = 8;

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
  options: { referenceMax?: Dec | null; referenceLabel?: string; lang?: Lang } = {},
): SanityWarning[] {
  const lang = options.lang ?? "fr";
  const t = mrrT(lang);
  const f = mrrFormat(lang);
  const fmtNumber = (value: Dec) => f.number(value, 0);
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
            message: t("engine.sanity.totalJump", {
              scenario: scenario.code,
              month: f.month(months[i], true),
              from: fmtNumber(prev),
              to: fmtNumber(totals[i]),
              change: `${change.gt(0) ? "+" : ""}${f.percent(change, 0)}`,
            }),
          });
        }
      }
    }
    if (jumpCount > MAX_PER_KIND) {
      out.push({
        level: "warning",
        code: "total_jump",
        scenario: scenario.code,
        message: t("engine.sanity.totalJumpMore", {
          scenario: scenario.code,
          count: jumpCount - MAX_PER_KIND,
        }),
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
              message: t("engine.sanity.codeJump", {
                scenario: scenario.code,
                month: f.month(months[i], true),
                code: s.code,
                type,
                delta: fmtNumber(delta),
                previous: fmtNumber(prev),
              }),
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
              message: t("engine.sanity.newCodeLarge", {
                scenario: scenario.code,
                month: f.month(months[i], true),
                code: s.code,
                type,
                amount: fmtNumber(s.mrr[i]),
                total: fmtNumber(totals[i - 1]),
              }),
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
        message: t("engine.sanity.codeJumpMore", {
          scenario: scenario.code,
          count: codeJumpCount - MAX_PER_KIND,
        }),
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
          message: t("engine.sanity.totalVsReference", {
            scenario: scenario.code,
            peak: fmtNumber(peak),
            reference: fmtNumber(reference),
            label: options.referenceLabel ? `, ${options.referenceLabel}` : "",
          }),
        });
      }
    }
  }
  out.push(...psYearWarnings(content, lang));
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === "critical" ? -1 : 1));
}

/** Les mêmes messages, pour les avis affichés à l'utilisateur. */
export const sanityNotices = (warnings: SanityWarning[], lang: Lang = "fr"): string[] => {
  const t = mrrT(lang);
  return warnings.map((w) =>
    t(w.level === "critical" ? "engine.sanity.noticeCritical" : "engine.sanity.notice", {
      message: w.message,
    }),
  );
};

/** Limite le nombre d'avis affichés (le détail complet reste dans le journal de la version). */
export function capNotices(notices: string[], max = 8, lang: Lang = "fr"): string[] {
  if (notices.length <= max) return notices;
  return [...notices.slice(0, max), mrrT(lang)("engine.sanity.capMore", { count: notices.length - max })];
}
