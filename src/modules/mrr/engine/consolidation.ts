import { addMonths, type IsoMonth } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { type MrrInputRow, normalizeRow } from "./calculate";
import type { VersionData } from "./model";
import { computeScenario } from "./scenario";
import { normalizePeriod, normalizeVat, parseAmount } from "./schema";

/**
 * Professional Services et consolidation annuelle des revenus prévus
 * (port de `professional_services.py` et `consolidation.py`) : un montant HT
 * par mois, jamais les mouvements ; ARR = 12 × MRR de décembre.
 */

export type PsInputRow = {
  scenario: unknown;
  client: unknown;
  period: unknown;
  amountHt: unknown;
  projectCode?: unknown;
  product?: unknown;
  vatPercent?: unknown;
  targetScenario?: string | null;
  sourceSheet?: string | null;
  sourceCell?: string | null;
  sourceHash?: string | null;
};

export type NormalizedPsRow = {
  scenario: string;
  client: string;
  period: IsoMonth;
  amountHt: Dec;
  projectCode: string | null;
  product: string | null;
  vatPercent: Dec | null;
  targetScenario: string | null;
  sourceSheet: string | null;
  sourceCell: string | null;
  sourceHash: string | null;
};

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

export function normalizePsRow(row: PsInputRow): NormalizedPsRow {
  if (!text(row.scenario) || !text(row.client)) throw new Error("Scénario et client PS obligatoires.");
  const target = row.targetScenario ?? null;
  if (target !== null && target !== "BC" && target !== "SF") {
    throw new Error("Correspondance PS attendue : BC, SF ou non renseignée.");
  }
  return {
    scenario: text(row.scenario),
    client: text(row.client),
    period: normalizePeriod(row.period),
    amountHt: parseAmount(row.amountHt, { allowNone: false }) as Dec,
    projectCode: text(row.projectCode) || null,
    product: text(row.product) || null,
    vatPercent: normalizeVat(row.vatPercent),
    targetScenario: target,
    sourceSheet: row.sourceSheet ?? null,
    sourceCell: row.sourceCell ?? null,
    sourceHash: row.sourceHash ?? null,
  };
}

export function psKey(row: NormalizedPsRow, scenario = row.scenario): string {
  return JSON.stringify([scenario, row.client, row.projectCode, row.product, row.period]);
}

export const PS_LABELS = new Set([
  "ps",
  "professional services",
  "professional service",
  "professionnal service",
  "services professionnels",
  "non recurring",
]);

export type AnnualConsolidation = {
  scenario: string;
  year: number;
  recurring: Dec | null;
  ps: Dec | null;
  total: Dec | null;
  mrrMonths: number;
  psMonths: number;
  coverage: string;
  decemberMrr: Dec | null;
  decemberArr: Dec | null;
};
export type MonthlyConsolidation = {
  scenario: string;
  month: IsoMonth;
  recurring: Dec | null;
  ps: Dec | null;
  total: Dec | null;
};
export type ConsolidationControl = {
  code: string;
  scenario: string | null;
  year: number | null;
  message: string;
};
export type Consolidation = {
  annual: AnnualConsolidation[];
  monthly: MonthlyConsolidation[];
  controls: ConsolidationControl[];
};

/** Port de `consolidate` (contrôles stricts : aucun zéro n'est inventé pour un mois absent). */
export function consolidate(
  mrrRows: MrrInputRow[],
  psRows: PsInputRow[] = [],
  mapping: Record<string, string | null> = {},
): Consolidation {
  const mrr = mrrRows.map((row) => normalizeRow(row));
  const ps = psRows.map(normalizePsRow);
  const controls: ConsolidationControl[] = [];
  const blocked = new Set<string>();
  const groupKey = (scenario: string, year: number) => `${scenario}\u0000${year}`;
  const add = (code: string, message: string, scenario: string | null = null, year: number | null = null) =>
    controls.push({ code, scenario, year, message });
  const target = (row: NormalizedPsRow) => mapping[row.scenario] || row.targetScenario || row.scenario;
  const sources = new Map<string, Set<string>>();
  for (const row of ps) {
    const t = target(row);
    sources.set(t, (sources.get(t) ?? new Set()).add(row.scenario));
  }
  if ([...sources.values()].some((set) => set.size > 1)) {
    throw new Error("Deux scénarios PS ne peuvent pas être fusionnés dans le même scénario.");
  }
  if (Object.values(mapping).some((value) => value !== null && value !== "BC" && value !== "SF")) {
    throw new Error("Correspondance attendue : BC, SF ou scénario source conservé.");
  }
  const mr = new Map<string, Dec>();
  const pr = new Map<string, Dec>();
  const groups = new Map<string, [string, number]>();
  const seen = new Set<string>();
  const monthKey = (scenario: string, month: IsoMonth) => `${scenario}\u0000${month}`;
  for (const row of mrr) {
    const scenario = row.scenario === "MC" ? "SF" : row.scenario;
    const key = JSON.stringify([scenario, row.client, row.projectCode, row.product, row.period]);
    const year = Number(row.period.slice(0, 4));
    groups.set(groupKey(scenario, year), [scenario, year]);
    if (PS_LABELS.has(norm(row.product))) {
      add(
        "PS_EXCLU_DU_MRR",
        "Ligne identifiée PS : exclue du revenu récurrent ; utiliser le détail PS dédié.",
        scenario,
        year,
      );
      continue;
    }
    if (seen.has(key) || row.mrr === null) {
      blocked.add(groupKey(scenario, year));
      add("MRR_INVALIDE", "Doublon ou montant vide : total combiné non disponible.", scenario, year);
      continue;
    }
    seen.add(key);
    const mk = monthKey(scenario, row.period);
    mr.set(mk, (mr.get(mk) ?? ZERO).plus(row.mrr));
  }
  const series = new Map<string, Set<IsoMonth>>();
  for (const key of seen) {
    const parsed = JSON.parse(key) as string[];
    const identity = JSON.stringify(parsed.slice(0, 4));
    series.set(identity, (series.get(identity) ?? new Set()).add(parsed[4]));
  }
  for (const [identity, periods] of series) {
    const [scenario, client, project, product] = JSON.parse(identity) as string[];
    const sorted = [...periods].sort();
    for (let current = sorted[0]; current <= sorted[sorted.length - 1]; current = addMonths(current, 1)) {
      if (!periods.has(current)) {
        const year = Number(current.slice(0, 4));
        blocked.add(groupKey(scenario, year));
        add(
          "MOIS_MRR_MANQUANT",
          `${client} / ${project} / ${product} : ${current.slice(5)}/${current.slice(0, 4)} absent.`,
          scenario,
          year,
        );
      }
    }
  }
  const psSeen = new Set<string>();
  for (const row of ps) {
    const scenario = target(row);
    const key = psKey(row, scenario);
    const year = Number(row.period.slice(0, 4));
    groups.set(groupKey(scenario, year), [scenario, year]);
    if (psSeen.has(key)) throw new Error("Observation PS dupliquée dans la consolidation.");
    psSeen.add(key);
    if (row.projectCode && row.product && seen.has(key)) {
      blocked.add(groupKey(scenario, year));
      add(
        "CHEVAUCHEMENT",
        "Même identité/mois dans MRR et PS : vérifier le classement ; total combiné bloqué.",
        scenario,
        year,
      );
    }
    const mk = monthKey(scenario, row.period);
    pr.set(mk, (pr.get(mk) ?? ZERO).plus(row.amountHt));
  }
  add(
    "PERIMETRE",
    "MRR = revenus récurrents prévus selon la saisie HT. Les libellés PS reconnus sont exclus ; un libellé ambigu reste à vérifier métier.",
  );
  if (ps.some((row) => !row.projectCode || !row.product)) {
    add(
      "IDENTITES_PS_INCOMPLETES",
      "Sans projet/produit, le non-chevauchement avec le MRR ne peut pas être prouvé automatiquement.",
    );
  }
  const monthly: MonthlyConsolidation[] = [];
  const annual: AnnualConsolidation[] = [];
  const sortedGroups = [...groups.values()].sort(([a, y1], [b, y2]) => (a === b ? y1 - y2 : a < b ? -1 : 1));
  for (const [scenario, year] of sortedGroups) {
    const inGroup = (key: string) => key.startsWith(`${scenario}\u0000${year}-`);
    const mk = [...mr.keys()].filter(inGroup).sort();
    const pk = [...pr.keys()].filter(inGroup).sort();
    const isBlocked = blocked.has(groupKey(scenario, year));
    for (const key of [...new Set([...mk, ...pk])].sort()) {
      const a = mr.get(key) ?? null;
      const b = pr.get(key) ?? null;
      monthly.push({
        scenario,
        month: key.split("\u0000")[1],
        recurring: a,
        ps: b,
        total: a !== null && b !== null && !isBlocked ? a.plus(b) : null,
      });
    }
    const a = mk.length ? mk.reduce((acc, k) => acc.plus(mr.get(k) ?? ZERO), ZERO) : null;
    const b = pk.length ? pk.reduce((acc, k) => acc.plus(pr.get(k) ?? ZERO), ZERO) : null;
    const monthsOf = (keys: string[]) => keys.map((k) => k.split("\u0000")[1]).join();
    const sameMonths = mk.length > 0 && monthsOf(mk) === monthsOf(pk);
    const decemberKey = mk.find((k) => k.endsWith("-12"));
    const closing = decemberKey ? (mr.get(decemberKey) ?? null) : null;
    if (!sameMonths) {
      add(
        "COUVERTURES_DIFFERENTES",
        "Total combiné indisponible : aligner les scénarios et les mois MRR/PS (zéro explicite si confirmé).",
        scenario,
        year,
      );
    }
    annual.push({
      scenario,
      year,
      recurring: a,
      ps: b,
      total: sameMonths && !isBlocked && a !== null && b !== null ? a.plus(b) : null,
      mrrMonths: mk.length,
      psMonths: pk.length,
      coverage:
        sameMonths && mk.length === 12 ? "Année complète" : "Période partielle ou couvertures différentes",
      decemberMrr: closing,
      decemberArr: closing === null ? null : closing.times(12),
    });
  }
  return { annual, monthly, controls };
}

export type ModuleAnnualRevenue = {
  scenarioId: string;
  scenario: string;
  year: number;
  months: number;
  recurring: Dec;
  ps: Dec;
  total: Dec;
  decemberMrr: Dec | null;
  decemberArr: Dec | null;
};

/**
 * Consolidation annuelle du module : dans une version, l'horizon est complet
 * (mois absent = 0 MRR) et une ligne PS absente vaut 0 ; seuls les mois de
 * l'horizon sont comptés.
 */
export function moduleConsolidation(data: VersionData): ModuleAnnualRevenue[] {
  const result: ModuleAnnualRevenue[] = [];
  for (const scenario of data.scenarios) {
    const computation = computeScenario(
      data.lines.filter((line) => line.scenarioId === scenario.id),
      data.horizon,
      data.closingMonth,
      scenario.code,
    );
    const ps = data.ps.filter((row) => row.scenarioId === scenario.id);
    const years = [...new Set(computation.months.map((m) => Number(m.slice(0, 4))))];
    for (const year of years) {
      const months = computation.monthly.filter((bridge) => bridge.month.startsWith(`${year}-`));
      const recurring = months.reduce((acc, bridge) => acc.plus(bridge.closing), ZERO);
      const services = ps
        .filter((row) => row.month.startsWith(`${year}-`) && row.month >= data.horizon.start)
        .reduce((acc, row) => acc.plus(new D(row.amount)), ZERO);
      const december = months.find((bridge) => bridge.month.endsWith("-12"));
      result.push({
        scenarioId: scenario.id,
        scenario: scenario.code,
        year,
        months: months.length,
        recurring,
        ps: services,
        total: recurring.plus(services),
        decemberMrr: december?.closing ?? null,
        decemberArr: december ? december.closing.times(12) : null,
      });
    }
  }
  return result;
}
