import { addMonths, type IsoMonth, monthRange } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { defaultHorizon } from "./actuals";
import type { Horizon, MrrContent } from "./model";

/**
 * Budget d'une année future : extension de l'horizon d'un brouillon, un exercice (année civile) à la fois
 * ou plusieurs d'un coup.
 *
 * Règle par défaut (« report à plat ») : pour chaque scénario et chaque ligne MRR, chaque mois des années
 * ajoutées reprend le MRR du DERNIER mois de l'horizon d'origine (décembre de l'année précédente quand
 * l'horizon finit en décembre, ce qui est le cas de tout horizon créé par l'application). Une ligne à 0 en
 * décembre reste à 0. Un saut de plusieurs années crée aussi les années intermédiaires. Si l'horizon ne
 * finissait pas en décembre, l'année en cours est d'abord complétée avec le même niveau.
 *
 * Professional Services : NON reportés. Les PS ne sont pas récurrents ; l'année ajoutée n'en contient aucun
 * tant que l'utilisateur n'en saisit pas.
 *
 * Tous les mois ajoutés sont des mois de prévision (postérieurs à la clôture) : ils sont éditables.
 *
 * Suppression : seule la dernière année est retirable, et seulement si elle est « intacte » (chaque mois de
 * chaque ligne égal au report de décembre de l'année précédente, aucun PS). L'horizon ne passe jamais sous
 * l'horizon par défaut de la clôture (au moins un exercice de prévision après la clôture).
 */

export class HorizonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HorizonError";
  }
}

/** Durée maximale d'un horizon (années d'écart entre le premier et le dernier mois), comme à la création. */
export const MAX_HORIZON_SPAN_YEARS = 10;

const yearOf = (month: IsoMonth) => Number(month.slice(0, 4));

/** Années qu'on peut ajouter à un horizon : de l'année suivante à la limite de durée. */
export function addableYears(horizon: Horizon): number[] {
  const first = yearOf(horizon.end) + 1;
  const last = yearOf(horizon.start) + MAX_HORIZON_SPAN_YEARS;
  const years: number[] = [];
  for (let year = first; year <= last; year++) years.push(year);
  return years;
}

export type HorizonExtension = {
  content: MrrContent;
  horizon: Horizon;
  /** Mois ajoutés à l'horizon, dans l'ordre. */
  addedMonths: IsoMonth[];
  /** Années ajoutées (intermédiaires comprises). */
  addedYears: number[];
  /** Mois dont le niveau est reporté (dernier mois de l'horizon d'origine). */
  sourceMonth: IsoMonth;
  /** Lignes dont le report est non nul. */
  carriedLines: number;
};

/** Prolonge l'horizon jusqu'à décembre de `targetYear` en reportant le MRR du dernier mois sur chaque ligne. */
export function extendHorizonWithCarryOver(content: MrrContent, targetYear: number): HorizonExtension {
  const { horizon } = content;
  if (!Number.isInteger(targetYear) || targetYear <= yearOf(horizon.end)) {
    throw new HorizonError(`L'année ${targetYear} est déjà couverte par l'horizon (${horizon.end}).`);
  }
  if (targetYear > yearOf(horizon.start) + MAX_HORIZON_SPAN_YEARS) {
    throw new HorizonError(
      `L'horizon ne peut pas dépasser ${MAX_HORIZON_SPAN_YEARS} ans (jusqu'en ${yearOf(horizon.start) + MAX_HORIZON_SPAN_YEARS}).`,
    );
  }
  const newEnd = `${targetYear}-12`;
  const addedMonths = monthRange(addMonths(horizon.end, 1), newEnd);
  let carriedLines = 0;
  const lines = content.lines.map((line) => {
    const base = line.values[horizon.end];
    if (!base || new D(base).eq(0)) return line;
    carriedLines += 1;
    const values = { ...line.values };
    for (const month of addedMonths) values[month] = base;
    return { ...line, values };
  });
  const addedYears = [...new Set(addedMonths.map(yearOf))];
  return {
    content: { ...content, horizon: { start: horizon.start, end: newEnd }, lines },
    horizon: { start: horizon.start, end: newEnd },
    addedMonths,
    addedYears,
    sourceMonth: horizon.end,
    carriedLines,
  };
}

export type LastYearRemoval =
  | { ok: true; year: number; newEnd: IsoMonth; removedMonths: IsoMonth[] }
  | { ok: false; reason: string };

/** La dernière année de l'horizon est-elle retirable (intacte, hors horizon par défaut) ? */
export function planLastYearRemoval(content: MrrContent, closingMonth: IsoMonth): LastYearRemoval {
  const { horizon } = content;
  const year = yearOf(horizon.end);
  const newEnd = `${year - 1}-12`;
  const floor = defaultHorizon(closingMonth).end;
  if (newEnd < floor || newEnd <= horizon.start) {
    return {
      ok: false,
      reason: `${year} fait partie de l'horizon de base de cette version (au moins un exercice après la clôture) : elle ne peut pas être retirée.`,
    };
  }
  const removedMonths = monthRange(`${year}-01`, horizon.end).filter((m) => m >= horizon.start);
  const edited = new Set<string>();
  for (const line of content.lines) {
    const base = new D(line.values[newEnd] ?? "0");
    for (const month of removedMonths) {
      if (!new D(line.values[month] ?? "0").eq(base)) {
        edited.add(`${line.client} · ${line.projectCode} · ${line.product}`);
        break;
      }
    }
  }
  if (edited.size > 0) {
    const sample = [...edited].slice(0, 3).join(" ; ");
    return {
      ok: false,
      reason: `L'année ${year} a été modifiée (${edited.size} ligne${edited.size > 1 ? "s" : ""} différente${edited.size > 1 ? "s" : ""} du report de décembre ${year - 1}, par exemple : ${sample}). Rétablissez le report ou conservez l'année.`,
    };
  }
  const psCount = content.ps.filter((row) => row.month.startsWith(`${year}-`)).length;
  if (psCount > 0) {
    return {
      ok: false,
      reason: `L'année ${year} contient ${psCount} prestation${psCount > 1 ? "s" : ""} Professional Services : supprimez-les avant de retirer l'année.`,
    };
  }
  return { ok: true, year, newEnd, removedMonths };
}

/** Retire la dernière année (intacte) de l'horizon ; lève `HorizonError` avec l'explication sinon. */
export function removeLastYear(content: MrrContent, closingMonth: IsoMonth): HorizonExtension["content"] {
  const plan = planLastYearRemoval(content, closingMonth);
  if (!plan.ok) throw new HorizonError(plan.reason);
  const removed = new Set(plan.removedMonths);
  return {
    ...content,
    horizon: { start: content.horizon.start, end: plan.newEnd },
    lines: content.lines.map((line) => {
      const values = Object.fromEntries(Object.entries(line.values).filter(([month]) => !removed.has(month)));
      return { ...line, values };
    }),
    ps: content.ps.filter((row) => !removed.has(row.month)),
  };
}
