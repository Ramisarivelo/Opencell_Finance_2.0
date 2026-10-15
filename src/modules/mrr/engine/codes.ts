import { addMonths, type IsoMonth } from "@/lib/core/dates";
import { frMonth } from "@/lib/core/format";
import { type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import type { MrrLine } from "./model";
import type { MovementType } from "./schema";

/**
 * Classification des mouvements MRR : règle DAX du modèle Power BI, appliquée par
 * (code projet « Long code » × scénario × mois). SOURCE UNIQUE des mouvements du module.
 *
 * Pour chaque ligne (code, mois, scénario), avec MRR = somme du MRR de toutes les lignes
 * (clients, produits) du code, PrevMRR = MRR du même code et scénario le mois calendaire
 * précédent (0 sinon) :
 *
 *   _delta       = MRR − PrevMRR
 *   _firstPeriod = premier mois où le code a un MRR > 0 (dans ce scénario)
 *   _isNewYear   = année du mois = année de _firstPeriod
 *   SWITCH(TRUE(),
 *     _isNewYear && MRR > 0,                    "New",          -- toute l'année civile de première activation
 *     MRR = 0 && PrevMRR > 0,                   "Churn",
 *     MRR > 0 && PrevMRR = 0 && NOT _isNewYear, "Reactivation", -- reprise après l'année de création
 *     _delta > 0 && PrevMRR > 0,                "Upsell",
 *     _delta < 0 && MRR > 0,                    "Downsell",
 *     _delta = 0 && PrevMRR > 0,                "Carry-over",
 *     MRR = 0 && PrevMRR = 0,                   "No MRR",
 *     "Downsell")
 *
 * Montant d'un mouvement = `delta` pour New, Reactivation, Upsell, Downsell et Churn ; Carry-over
 * et No MRR ne sont pas des mouvements. Conséquence (assumée, c'est la règle du modèle) : pendant
 * l'année de création d'un code, toute variation, à la hausse comme à la baisse, est un « New »
 * (signé) ; ex. un code créé en mars à 100 puis porté à 150 en juin et ramené à 120 en octobre
 * donne New +100 (mars), New +50 (juin), New −30 (octobre), puis Upsell/Downsell dès l'année suivante.
 * Identité exacte par mois : Ouverture (ΣPrevMRR) + New + Reactivation + Upsell + Downsell + Churn
 * = Clôture (ΣMRR).
 *
 * Mois d'ouverture de l'horizon (premier mois) : pas de mouvement (PrevMRR = MRR), et un code actif
 * à l'ouverture est réputé créé avant l'horizon (jamais « New » dans l'horizon). L'historique antérieur
 * à l'horizon n'est pas connu : un code inactif à l'ouverture dont l'activité remonte avant l'horizon
 * est classé New (et non Reactivation) à sa reprise.
 */

export type DaxClass = MovementType | "Carry-over" | "No MRR";

export function isMovementClass(type: DaxClass): type is MovementType {
  return type !== "Carry-over" && type !== "No MRR";
}

/** Clé de regroupement d'un code projet (casse, espaces et accents ignorés). */
export function codeKeyOf(projectCode: string): string {
  return norm(projectCode);
}

const yearOf = (month: IsoMonth) => month.slice(0, 4);

/** Classification DAX d'une ligne (code, mois, scénario). */
export function classifyDax(input: {
  mrr: Dec;
  prev: Dec;
  period: IsoMonth;
  firstPeriod: IsoMonth | null;
}): DaxClass {
  const { mrr, prev, period, firstPeriod } = input;
  const delta = mrr.minus(prev);
  const isNewYear = firstPeriod !== null && yearOf(period) === yearOf(firstPeriod);
  if (isNewYear && mrr.gt(0)) return "New";
  if (mrr.eq(0) && prev.gt(0)) return "Churn";
  if (mrr.gt(0) && prev.eq(0) && !isNewYear) return "Reactivation";
  if (delta.gt(0) && prev.gt(0)) return "Upsell";
  if (delta.lt(0) && mrr.gt(0)) return "Downsell";
  if (delta.eq(0) && prev.gt(0)) return "Carry-over";
  if (mrr.eq(0) && prev.eq(0)) return "No MRR";
  return "Downsell";
}

export type ClassifiedSeries = {
  prev: Dec[];
  delta: Dec[];
  types: DaxClass[];
  firstPeriod: IsoMonth | null;
};

/** Classe une série mensuelle (un code × un scénario) ; `months[0]` est le mois d'ouverture. */
export function classifySeries(values: Dec[], months: IsoMonth[]): ClassifiedSeries {
  const prev: Dec[] = [];
  const delta: Dec[] = [];
  const types: DaxClass[] = [];
  let firstPeriod: IsoMonth | null = null;
  if (values.length && values[0].gt(0)) firstPeriod = addMonths(months[0], -12);
  else {
    for (let i = 1; i < values.length; i++) {
      if (values[i].gt(0)) {
        firstPeriod = months[i];
        break;
      }
    }
  }
  values.forEach((mrr, i) => {
    if (i === 0) {
      prev.push(mrr);
      delta.push(ZERO);
      types.push(mrr.gt(0) ? "Carry-over" : "No MRR");
      return;
    }
    const p = values[i - 1];
    prev.push(p);
    delta.push(mrr.minus(p));
    types.push(classifyDax({ mrr, prev: p, period: months[i], firstPeriod }));
  });
  return { prev, delta, types, firstPeriod };
}

/** Série d'un code projet dans un scénario : MRR agrégé et classification. */
export type CodeSeries = ClassifiedSeries & {
  key: string;
  code: string;
  projectName: string | null;
  lineIds: string[];
  mrr: Dec[];
};

export function buildCodeSeries(lines: MrrLine[], months: IsoMonth[]): CodeSeries[] {
  const groups = new Map<string, { code: string; name: string | null; lines: MrrLine[]; mrr: Dec[] }>();
  for (const line of lines) {
    const key = codeKeyOf(line.projectCode);
    let group = groups.get(key);
    if (!group) {
      group = { code: line.projectCode.trim(), name: null, lines: [], mrr: months.map(() => ZERO) };
      groups.set(key, group);
    }
    group.lines.push(line);
    const name = (line.projectName ?? "").trim();
    if (!group.name && name && name !== "-" && name !== "—") group.name = name;
    months.forEach((month, i) => {
      const raw = line.values[month];
      if (raw) group.mrr[i] = group.mrr[i].plus(raw);
    });
  }
  return [...groups.entries()].map(([key, group]) => ({
    key,
    code: group.code,
    projectName: group.name,
    lineIds: group.lines.map((l) => l.id),
    mrr: group.mrr,
    ...classifySeries(group.mrr, months),
  }));
}

/** Raison lisible de la classification d'un mois (aperçu de l'éditeur). */
export function explainClass(
  type: DaxClass,
  period: IsoMonth,
  firstPeriod: IsoMonth | null,
  code: string,
): string {
  const year = period.slice(0, 4);
  switch (type) {
    case "New":
      return `sera classé New : le code ${code} est nouveau en ${year} (première activité en ${frMonth(firstPeriod ?? period)}) ; toute variation de l'année de création est un New.`;
    case "Reactivation":
      return `sera classé Reactivation : le code ${code} était à 0 le mois précédent après son année de création.`;
    case "Churn":
      return `sera classé Churn : le MRR du code ${code} retombe à 0.`;
    case "Upsell":
      return `sera classé Upsell : le MRR du code ${code} augmente alors qu'il était déjà actif.`;
    case "Downsell":
      return `sera classé Downsell : le MRR du code ${code} baisse mais reste positif.`;
    case "Carry-over":
      return `ne crée aucun mouvement : le MRR total du code ${code} est inchangé (les lignes du code se compensent).`;
    default:
      return `ne crée aucun mouvement : le code ${code} reste à 0.`;
  }
}
