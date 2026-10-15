import type { IsoMonth } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import {
  type CalculatedRow,
  type CalculationIssue,
  calculateMrr,
  type MrrInputRow,
  normalizeRow,
  seriesKeyOf,
} from "./calculate";
import type { VersionData } from "./model";
import { computeScenario, linesToRows } from "./scenario";
import { isFrequency } from "./schema";

/**
 * Contrôles du MRR avant validation et avant transfert vers la Base de
 * facturation (port de `summary.py` + règles du module) : écart de pont, écart
 * d'identité, doublons, MRR négatif ou vide, mois manquants, périodicité, TVA,
 * doublons PS et double comptage PS / MRR.
 */

export type ControlResult = {
  code: string;
  label: string;
  count: number;
  blocking: boolean;
  interpretation: string;
  action: string;
  details: string[];
};

export type ControlReport = {
  controls: ControlResult[];
  blocking: ControlResult[];
  valid: boolean;
};

function control(
  code: string,
  label: string,
  details: string[],
  blocking: boolean,
  action: string,
): ControlResult {
  return {
    code,
    label,
    count: details.length,
    blocking: blocking && details.length > 0,
    interpretation: details.length === 0 ? "Contrôle satisfaisant." : "Anomalie détectée.",
    action,
    details: details.slice(0, 50),
  };
}

function lineLabel(line: { client: string; projectCode: string; product: string }) {
  return `${line.client} / ${line.projectCode} / ${line.product}`;
}

function identity(client: string | null, projectCode: string | null, product: string | null) {
  return [client, projectCode, product].map((v) => norm(v)).join("\u0000");
}

/** Contrôles d'une version du module (tous scénarios). */
export function checkVersion(data: VersionData): ControlReport {
  const duplicates: string[] = [];
  const negatives: string[] = [];
  const bridgeGaps: string[] = [];
  const identityGaps: string[] = [];
  const frequencies: string[] = [];
  const identities: string[] = [];
  const psDuplicates: string[] = [];
  const psOverlaps: string[] = [];
  const psIncomplete: string[] = [];
  const scenarioCodes: string[] = [];
  const seenCodes = new Set<string>();
  for (const scenario of data.scenarios) {
    if (!scenario.code.trim() || seenCodes.has(scenario.code.trim().toUpperCase())) {
      scenarioCodes.push(`Code « ${scenario.code} »`);
    }
    seenCodes.add(scenario.code.trim().toUpperCase());
    const lines = data.lines.filter((line) => line.scenarioId === scenario.id);
    const seen = new Map<string, string>();
    for (const line of lines) {
      const key = identity(line.client, line.projectCode, line.product);
      if (seen.has(key)) duplicates.push(`${scenario.code} : ${lineLabel(line)}`);
      seen.set(key, line.id);
      if (!line.client.trim() || !line.projectCode.trim() || !line.product.trim()) {
        identities.push(`${scenario.code} : ${lineLabel(line)}`);
      }
      if (!isFrequency(line.frequency))
        frequencies.push(`${scenario.code} : ${lineLabel(line)} (${line.frequency})`);
      for (const [month, value] of Object.entries(line.values)) {
        if (new D(value).lt(0)) negatives.push(`${scenario.code} : ${lineLabel(line)}, ${month}`);
      }
    }
    const computation = computeScenario(lines, data.horizon, data.closingMonth, scenario.code);
    for (const bridge of computation.monthly) {
      if (!bridge.bridgeGap.eq(0)) bridgeGaps.push(`${scenario.code} : ${bridge.month}`);
      if (!bridge.identityGap.eq(0)) identityGaps.push(`${scenario.code} : ${bridge.month}`);
    }
    const psSeen = new Set<string>();
    for (const row of data.ps.filter((r) => r.scenarioId === scenario.id)) {
      const key = `${identity(row.client, row.projectCode, row.product)}\u0000${row.month}`;
      const label = `${scenario.code} : ${row.client} / ${row.projectCode ?? "—"} / ${row.product ?? "—"}, ${row.month}`;
      if (psSeen.has(key)) psDuplicates.push(label);
      psSeen.add(key);
      if (!row.projectCode || !row.product) psIncomplete.push(label);
      else if (seen.has(identity(row.client, row.projectCode, row.product))) psOverlaps.push(label);
    }
  }
  const controls = [
    control(
      "SCENARIO_CODE",
      "Codes de scénario",
      scenarioCodes,
      true,
      "Donner un code unique à chaque scénario.",
    ),
    control(
      "DUPLICATE_IDENTITY",
      "Doublons identité/scénario/mois",
      duplicates,
      true,
      "Fusionner ou supprimer la ligne en double.",
    ),
    control(
      "MISSING_IDENTITY",
      "Identité incomplète",
      identities,
      true,
      "Renseigner client, projet et produit.",
    ),
    control(
      "INVALID_FREQUENCY",
      "Périodicité inconnue",
      frequencies,
      true,
      "Choisir une périodicité valide.",
    ),
    control("NEGATIVE_MRR", "MRR négatif", negatives, true, "Corriger le montant (MRR ≥ 0)."),
    control("BRIDGE_GAP", "Écart pont non nul", bridgeGaps, true, "Vérifier les mouvements."),
    control(
      "IDENTITY_GAP",
      "Écart identité non nul",
      identityGaps,
      true,
      "Vérifier Carry-over, New et Upsell.",
    ),
    control(
      "PS_DUPLICATE",
      "Doublons Professional Services",
      psDuplicates,
      true,
      "Supprimer la ligne PS en double.",
    ),
    control(
      "PS_MRR_OVERLAP",
      "Double comptage PS / MRR",
      psOverlaps,
      true,
      "Une même prestation ne peut pas être à la fois récurrente et PS.",
    ),
    control(
      "PS_INCOMPLETE",
      "PS sans projet ou produit",
      psIncomplete,
      false,
      "Compléter projet et produit pour la facturation.",
    ),
  ];
  const blocking = controls.filter((c) => c.blocking);
  return { controls, blocking, valid: blocking.length === 0 };
}

/** Lignes d'entrée du moteur pour tous les scénarios d'une version (code scénario = libellé de série). */
export function versionInputRows(data: VersionData): MrrInputRow[] {
  return data.scenarios.flatMap((scenario) =>
    linesToRows(
      data.lines.filter((line) => line.scenarioId === scenario.id),
      data.horizon,
      scenario.code,
    ),
  );
}

// ——— Port de `build_summary` (synthèse consolidée, export Summary) ———

export type SummaryMonthly = {
  scenario: string;
  month: IsoMonth;
  stock: Dec;
  carryOver: Dec;
  newMrr: Dec;
  upsell: Dec;
  downsell: Dec;
  churn: Dec;
  bridgeGap: Dec;
  identityGap: Dec;
  observations: number;
};

export type SummaryTotal = {
  scenario: string;
  lastMonth: IsoMonth;
  finalStock: Dec;
  newMrr: Dec;
  upsell: Dec;
  downsell: Dec;
  churn: Dec;
};

export type SummaryControl = { label: string; count: number; interpretation: string; action: string };

export function buildSummary(
  inputRows: MrrInputRow[],
  calculated: CalculatedRow[],
  { calculationIssues = [] as CalculationIssue[] } = {},
): { monthly: SummaryMonthly[]; totals: SummaryTotal[]; controls: SummaryControl[] } {
  const groups = new Map<string, SummaryMonthly>();
  for (const row of calculated) {
    const key = `${row.scenario}\u0000${row.period}`;
    const group = groups.get(key) ?? {
      scenario: row.scenario,
      month: row.period,
      stock: ZERO,
      carryOver: ZERO,
      newMrr: ZERO,
      upsell: ZERO,
      downsell: ZERO,
      churn: ZERO,
      bridgeGap: ZERO,
      identityGap: ZERO,
      observations: 0,
    };
    group.stock = group.stock.plus(row.mrr);
    group.carryOver = group.carryOver.plus(row.carryOver);
    group.newMrr = group.newMrr.plus(row.newMrr);
    group.upsell = group.upsell.plus(row.upsell);
    group.downsell = group.downsell.plus(row.downsell);
    group.churn = group.churn.plus(row.churn);
    group.bridgeGap = group.bridgeGap.plus(row.bridgeGap);
    group.identityGap = group.identityGap.plus(row.identityGap);
    group.observations += 1;
    groups.set(key, group);
  }
  const monthly = [...groups.values()].sort((a, b) =>
    a.scenario === b.scenario ? (a.month < b.month ? -1 : 1) : a.scenario < b.scenario ? -1 : 1,
  );
  const totals: SummaryTotal[] = [];
  for (const scenario of [...new Set(monthly.map((m) => m.scenario))]) {
    const rows = monthly.filter((m) => m.scenario === scenario);
    const last = rows[rows.length - 1];
    const sumOf = (field: "newMrr" | "upsell" | "downsell" | "churn") =>
      rows.reduce((acc, r) => acc.plus(r[field]), ZERO);
    totals.push({
      scenario,
      lastMonth: last.month,
      finalStock: last.stock,
      newMrr: sumOf("newMrr"),
      upsell: sumOf("upsell"),
      downsell: sumOf("downsell"),
      churn: sumOf("churn"),
    });
  }
  const controls: SummaryControl[] = [];
  const keys = new Map<string, number>();
  for (const row of inputRows) {
    try {
      const normalized = normalizeRow(row);
      const key = `${seriesKeyOf(normalized)}\u0000${normalized.period}`;
      keys.set(key, (keys.get(key) ?? 0) + 1);
    } catch {
      controls.push({
        label: "Ligne invalide",
        count: 1,
        interpretation: "La ligne n'est pas incluse dans les totaux.",
        action: "Corriger la saisie.",
      });
    }
  }
  const duplicates = [...keys.values()].reduce((acc, count) => acc + (count > 1 ? count - 1 : 0), 0);
  controls.push({
    label: "Doublons identité/scénario/mois",
    count: duplicates,
    interpretation: "Un doublon peut fausser les stocks et les flux.",
    action: "Corriger avant validation.",
  });
  const checks: [string, string, string][] = [
    ["MISSING_PERIOD", "Mois manquants", "Compléter la série sans créer un zéro implicite."],
    ["MISSING_MRR", "MRR vide", "Renseigner le montant ou maintenir le brouillon."],
    ["BRIDGE_GAP", "Écart pont non nul", "Vérifier les mouvements."],
    ["IDENTITY_GAP", "Écart identité non nul", "Vérifier Carry-over, New et Upsell."],
  ];
  for (const [code, label, action] of checks) {
    let count = calculationIssues.filter((issue) => issue.code === code).length;
    if (code === "BRIDGE_GAP") count = Math.max(count, monthly.filter((m) => !m.bridgeGap.eq(0)).length);
    if (code === "IDENTITY_GAP") count = Math.max(count, monthly.filter((m) => !m.identityGap.eq(0)).length);
    controls.push({
      label,
      count,
      interpretation: count === 0 ? "Contrôle satisfaisant." : "Anomalie détectée.",
      action,
    });
  }
  return { monthly, totals, controls };
}

/** Synthèse calculée d'une version (tous scénarios), pour l'export. */
export function versionSummary(data: VersionData) {
  const rows = versionInputRows(data);
  const result = calculateMrr(rows, { openingConvention: "reference" });
  return { ...buildSummary(rows, result.rows, { calculationIssues: result.issues }), calculation: result };
}
