/**
 * Scénarios du MRR : codes, libellés et correspondance feuille → scénario
 * (port de `billing/scenarios.py`).
 *
 * Une feuille est reconnue comme scénario par sa structure, puis associée à un
 * code par cette table, après normalisation (casse, tirets, espaces ignorés).
 * Les mêmes libellés servent à relire les blocs du Summary (« BOARD CASE:
 * Forecast » → « board case »). Une feuille de scénario absente de la table
 * bloque la lecture : aucune affectation silencieuse.
 */

/** Ordre d'affichage des codes connus ; tout autre code suit dans l'ordre alphabétique. */
export const ORDER = ["BC", "SF", "MC", "WC"] as const;

/** Libellés par défaut des scénarios du format v2. */
export const DEFAULT_LABELS: Record<string, string> = {
  BC: "Base case",
  SF: "Sales - Funnel",
  MC: "Mid case",
  WC: "Worst case",
};

export type ScenarioAlias = readonly [label: string, code: string];

export const SCENARIO_ALIASES: readonly ScenarioAlias[] = [
  ["Board - Forecast", "BC"],
  ["Board case", "BC"],
  // Sales funnel = code SF (celui du module MRR et du rapport Power BI), jamais MC.
  ["Sales - Funnel", "SF"],
  ["Sales Funnel", "SF"],
  ["Sales case", "SF"],
  ["SF", "SF"],
  ["BC", "BC"],
  ["Base case", "BC"],
  ["Mid case", "MC"],
  // MRR v6 livré avant la version finale.
  ["High - Sales", "BC"],
  ["Mid - Board", "MC"],
  ["Low - Cash", "WC"],
  // Libellés du Recap du format v2.
  ["Worst case", "WC"],
];

/** Libellé comparable : partie avant « : », sans casse, tirets ni espaces superflus. */
export function normalizeScenarioLabel(text: unknown): string {
  const value = String(text ?? "")
    .normalize("NFKC")
    .replace(/[﻿​]/g, "")
    .split(":")[0]
    .toLowerCase();
  return value.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

/** {libellé normalisé: code}, en refusant qu'un même libellé vise deux codes. */
export function aliasTable(aliases?: readonly ScenarioAlias[]): Map<string, string> {
  const table = new Map<string, string>();
  for (const [label, code] of aliases ?? SCENARIO_ALIASES) {
    const key = normalizeScenarioLabel(label);
    const existing = table.get(key);
    if (existing === undefined) table.set(key, code);
    else if (existing !== code) {
      throw new Error(`Libellé de scénario ambigu : « ${label} » vise ${existing} et ${code}.`);
    }
  }
  return table;
}

/** Code du scénario désigné par un nom de feuille ou un titre de bloc, sinon `null`. */
export function scenarioFor(label: unknown, table?: Map<string, string>): string | null {
  return (table ?? aliasTable()).get(normalizeScenarioLabel(label)) ?? null;
}

/** Codes distincts dans l'ordre d'affichage (BC, SF, MC, WC, puis les autres). */
export function orderedScenarios(codes: Iterable<string>): string[] {
  const unique = new Set(codes);
  const known = ORDER.filter((code) => unique.has(code));
  const others = [...unique].filter((code) => !(ORDER as readonly string[]).includes(code)).sort();
  return [...known, ...others];
}
