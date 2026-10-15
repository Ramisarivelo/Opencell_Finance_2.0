import {
  aliasTable,
  SCENARIO_ALIASES,
  type ScenarioAlias,
  scenarioFor,
} from "@/modules/billing/engine/scenarios";

/**
 * Codes des scénarios du module à partir d'un libellé (feuille de classeur ou valeur de la colonne
 * `Scenario` de Fact_Revenue), avec la table d'alias de la Base de facturation (« Base case » → BC…).
 * Un libellé inconnu devient un scénario libre : code dérivé du libellé, libellé d'origine conservé.
 */

export const SCENARIO_KNOWN_CODES = new Set(["BC", "MC", "WC"]);

export function slugCode(name: string, taken: Set<string>): string {
  const base =
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 12) || "SC";
  let code = base;
  let n = 2;
  while (taken.has(code)) code = `${base.slice(0, 9)}-${n++}`;
  taken.add(code);
  return code;
}

/** « Sales - Funnel » est le scénario SF du module (MC côté Base de facturation). */
export function moduleCode(code: string, label: string): string {
  return code === "MC" && /sales|funnel/i.test(label) ? "SF" : code;
}

/** Résout une liste de libellés en scénarios du module (code, libellé d'origine), sans doublon de code. */
export function resolveScenarioLabels(
  labels: (string | null)[],
  aliases: readonly ScenarioAlias[] = SCENARIO_ALIASES,
): Map<string | null, { code: string; label: string }> {
  const table = aliasTable(aliases);
  const taken = new Set<string>([...SCENARIO_KNOWN_CODES, ...table.values(), "SF"]);
  const out = new Map<string | null, { code: string; label: string }>();
  for (const raw of labels) {
    if (out.has(raw)) continue;
    const label = (raw ?? "").trim() || "Sans scénario";
    const known = scenarioFor(label, table);
    out.set(raw, { code: known ? moduleCode(known, label) : slugCode(label, taken), label });
  }
  return out;
}
