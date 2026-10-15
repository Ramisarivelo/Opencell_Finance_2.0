import { addMonths, type IsoMonth, monthOf } from "@/lib/core/dates";
import { D, ZERO } from "@/lib/core/money";
import { readWorkbook } from "@/lib/excel/workbook";
import { gridFromWorkbook } from "@/modules/billing/engine/reader/grid";
import { readMrrWorkbook, sha256Hex } from "@/modules/billing/engine/reader/read-mrr";
import { isScenarioSheet } from "@/modules/billing/engine/reader/read-v6";
import {
  aliasTable,
  SCENARIO_ALIASES,
  type ScenarioAlias,
  scenarioFor,
} from "@/modules/billing/engine/scenarios";
import type { ContentLine, ContentPs, ContentScenario, MrrContent } from "./engine/model";
import { type FileBlockAmount, type FileRole, type ReconciliationReport, reconcileMovements } from "./engine/reconcile";
import { normalizeFrequency, vatString } from "./engine/schema";

/**
 * Import d'un classeur dans le module MRR, avec les lecteurs de la Base de facturation
 * (`readMrrWorkbook`) : formats « MRR final » (Summary + Board - Forecast + Sales - Funnel),
 * v6 à trois scénarios (High - Sales / Mid - Board / Low - Cash) et v2 historique
 * (BaseCase / MidCase / WorstCase + Recap). Le résultat (`BillingSource`) est normalisé :
 *
 * - une ligne MRR = client × code projet × produit d'un scénario (doublons de lignes : valeurs
 *   additionnées), avec fréquence, nom du projet, date de début, valeurs mensuelles (bloc Closing) ;
 * - les lignes de services (NON RECURRING) deviennent des lignes Professional Services ;
 * - les scénarios gardent le nom de leur feuille ; une feuille de scénario inconnue de la table
 *   de la Base de facturation reçoit un code libre dérivé de son nom ;
 * - le mois de clôture est déduit du Summary (Net MRR YTD = Closing MRR), à défaut du nom du fichier.
 */

export type ImportedMrr = {
  content: MrrContent;
  format: "v6" | "v2";
  /** Clôture détectée (null si indéterminée : à saisir). */
  closingMonth: IsoMonth | null;
  closingSource: string | null;
  scenarios: { code: string; label: string; lines: number }[];
  psRows: number;
  warnings: string[];
  /**
   * Rapprochement des blocs de mouvements du classeur avec les mouvements dérivés par la règle DAX
   * (code projet × scénario). La règle DAX fait autorité ; le classeur n'est qu'informatif.
   */
  reconciliation: ReconciliationReport;
};

const KNOWN_CODES = new Set(["BC", "MC", "WC"]);

function slugCode(name: string, taken: Set<string>): string {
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

/** Table des scénarios : alias de la Base de facturation + feuilles de scénario au nom libre. */
function aliasesFor(sheets: { name: string; scenario: boolean }[]): ScenarioAlias[] {
  const aliases: ScenarioAlias[] = [...SCENARIO_ALIASES];
  const table = aliasTable(aliases);
  const taken = new Set<string>([...KNOWN_CODES, ...table.values()]);
  for (const sheet of sheets) {
    if (!sheet.scenario || scenarioFor(sheet.name, table) !== null) continue;
    aliases.push([sheet.name, slugCode(sheet.name.trim(), taken)]);
  }
  return aliases;
}

/** « Sales - Funnel » est le scénario SF du module (MC côté Base de facturation). */
function moduleCode(code: string, label: string): string {
  return code === "MC" && /sales|funnel/i.test(label) ? "SF" : code;
}

const idKey = (client: string, code: string | null, product: string | null) =>
  [client, code, product].map((v) => (v ?? "").trim().toLowerCase()).join("\u0000");

export async function parseMrrWorkbook(
  input: File | ArrayBuffer,
  fileName: string,
  options: { closing?: string | null } = {},
): Promise<ImportedMrr> {
  const buffer: ArrayBuffer =
    typeof File !== "undefined" && input instanceof File ? await input.arrayBuffer() : (input as ArrayBuffer);
  const book = await readWorkbook(buffer);
  const grid = gridFromWorkbook(book);
  const sheets = grid.sheetNames.map((name) => ({ name, scenario: isScenarioSheet(grid.sheet(name)) }));
  const aliases = aliasesFor(sheets);
  const result = readMrrWorkbook(grid, {
    sourceName: fileName,
    sha256: await sha256Hex(buffer),
    closing: options.closing ?? null,
    aliases,
  });
  const { source } = result;
  const blocking = source.errors.filter((e) => e.blocking);
  if (blocking.length) {
    throw new Error(
      blocking
        .slice(0, 6)
        .map((e) => e.message)
        .join("\n"),
    );
  }
  const warnings = source.warnings.map((w) => w.message).slice(0, 12);

  const scenarioCodes = new Map<string, string>();
  const scenarios: ContentScenario[] = source.metadata.scenarios.map((code) => {
    const label = (source.metadata.scenarioLabels[code] ?? code).trim();
    const key = moduleCode(code, label);
    scenarioCodes.set(code, key);
    return { key, code: key, label };
  });

  const lines = new Map<string, ContentLine>();
  const ps = new Map<string, ContentPs>();
  const months: string[] = [];
  const blockTotals = new Map<string, FileBlockAmount>();
  const FILE_ROLES = new Set<string>(["Opening", "New", "Upsell", "Downsell", "Churn", "Closing"]);
  for (const row of source.records) {
    const month = row.period.slice(0, 7);
    months.push(month);
    if (FILE_ROLES.has(row.sourceBlock) && row.projectCode) {
      const sk = scenarioCodes.get(row.scenario) ?? row.scenario;
      const key = [sk, row.projectCode, month, row.sourceBlock].join("");
      const total = blockTotals.get(key);
      if (total) total.amount = new D(total.amount).plus(row.amount).toFixed(2);
      else
        blockTotals.set(key, {
          scenarioKey: sk,
          projectCode: row.projectCode,
          month,
          role: row.sourceBlock as FileRole,
          amount: new D(row.amount).toFixed(2),
        });
    }
    const scenarioKey = scenarioCodes.get(row.scenario) ?? row.scenario;
    if (row.sourceBlock === "Professional Services") {
      const amount = new D(row.amount);
      if (amount.eq(0)) continue;
      const key = [scenarioKey, idKey(row.endCustomer, row.projectCode, row.revenueSubcategory), month].join(
        "|",
      );
      const existing = ps.get(key);
      if (existing) {
        existing.amount = new D(existing.amount).plus(amount).toFixed(2);
        continue;
      }
      ps.set(key, {
        scenarioKey,
        client: row.endCustomer,
        projectCode: row.projectCode,
        projectName: row.projectName,
        product: row.revenueSubcategory,
        month,
        amount: amount.toFixed(2),
        vatPercent: vatString(row.mrrVatPercent),
        source: "import",
        sourceSheet: row.sourceSheet,
        sourceCell: row.sourceCell,
      });
      continue;
    }
    if (row.sourceBlock !== "Closing") continue;
    const frequency = normalizeFrequency(row.billingMode);
    const key = [scenarioKey, idKey(row.endCustomer, row.projectCode, row.revenueSubcategory)].join("|");
    let line = lines.get(key);
    if (!line) {
      line = {
        scenarioKey,
        client: row.endCustomer,
        projectCode: row.projectCode ?? "",
        projectName: row.projectName,
        product: row.revenueSubcategory ?? "",
        startDate: row.startDate,
        frequency: frequency ?? "Monthly",
        vatPercent: vatString(row.mrrVatPercent),
        origin: "import",
        values: {},
      };
      lines.set(key, line);
    } else if (!line.startDate && row.startDate) line.startDate = row.startDate;
    const amount = new D(row.amount);
    if (amount.eq(0)) continue;
    line.values[month] = new D(line.values[month] ?? ZERO).plus(amount).toFixed(2);
  }
  if (!lines.size && !ps.size) throw new Error("Aucune ligne MRR ni Professional Services reconnue.");
  months.sort();
  // « Forecast 20261005_Cloture du 20260930.xlsx » : la date qui suit « Clôture du » fait foi sur le Summary.
  const named = /cl[oô]ture[\s_-]+du[\s_-]+(20\d{2})(\d{2})\d{2}/i.exec(fileName);
  const fromName =
    named && Number(named[2]) >= 1 && Number(named[2]) <= 12 ? `${named[1]}-${named[2]}` : null;
  const closing =
    (options.closing ? options.closing.slice(0, 7) : (fromName ?? source.metadata.closingMonth)) ?? null;
  let start = months[0];
  let end = months[months.length - 1];
  if (closing) {
    if (start >= closing) start = addMonths(closing, -1);
    if (end < closing) end = closing;
  }
  const content: MrrContent = {
    horizon: { start, end },
    scenarios,
    lines: [...lines.values()],
    ps: [...ps.values()],
  };
  const perScenario = scenarios.map((s) => ({
    code: s.code,
    label: s.label,
    lines: content.lines.filter((l) => l.scenarioKey === s.key).length,
  }));
  return {
    content,
    format: source.metadata.format === "v2" ? "v2" : "v6",
    closingMonth: closing ? monthOf(`${closing}-01`) : null,
    closingSource: options.closing
      ? "choisie"
      : fromName
        ? "nom du fichier (« Clôture du »)"
        : source.metadata.closingSource,
    scenarios: perScenario,
    psRows: content.ps.length,
    warnings,
    reconciliation: reconcileMovements(content, [...blockTotals.values()]),
  };
}

/** Compatibilité : contenu d'un classeur pour une clôture connue. */
export async function importMrr(file: File, closing: string): Promise<MrrContent> {
  return (await parseMrrWorkbook(file, file.name, { closing })).content;
}
