import type { IsoMonth } from "@/lib/core/dates";
import { type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { type Lang, type MrrTranslator, mrrT } from "../i18n";
import {
  type CalculatedRow,
  type CalculationIssue,
  type MrrInputRow,
  normalizeRow,
  seriesKeyOf,
} from "./calculate";
import type { VersionData } from "./model";
import { listNegatives, type NegativeAck } from "./negatives";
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

/** Libellé et action d'un contrôle (clés `engine.controls.label|action.<CODE>`) dans la langue demandée. */
function control(t: MrrTranslator, code: string, details: string[], blocking: boolean): ControlResult {
  return {
    code,
    label: t(`engine.controls.label.${code}`),
    count: details.length,
    blocking: blocking && details.length > 0,
    interpretation: details.length === 0 ? t("engine.controls.ok") : t("engine.controls.anomaly"),
    action: t(`engine.controls.action.${code}`),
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
export function checkVersion(data: VersionData, lang: Lang = "fr", acks: NegativeAck[] = []): ControlReport {
  const t = mrrT(lang);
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
      scenarioCodes.push(t("engine.controls.scenarioCodeDetail", { code: scenario.code }));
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
  // MRR négatif : avertissement (avoir à confirmer), jamais bloquant ; seules les cellules non confirmées comptent.
  for (const item of listNegatives(data, acks)) {
    if (!item.ack) {
      negatives.push(
        `${item.scenarioCode} : ${item.client} / ${item.projectCode} / ${item.product}, ${item.month} (${item.amount})`,
      );
    }
  }
  const controls = [
    control(t, "SCENARIO_CODE", scenarioCodes, true),
    control(t, "DUPLICATE_IDENTITY", duplicates, true),
    control(t, "MISSING_IDENTITY", identities, true),
    control(t, "INVALID_FREQUENCY", frequencies, true),
    control(t, "NEGATIVE_MRR", negatives, false),
    control(t, "BRIDGE_GAP", bridgeGaps, true),
    control(t, "IDENTITY_GAP", identityGaps, true),
    control(t, "PS_DUPLICATE", psDuplicates, true),
    control(t, "PS_MRR_OVERLAP", psOverlaps, true),
    control(t, "PS_INCOMPLETE", psIncomplete, false),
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

// ——— Port de `build_summary` (synthèse par série, règle historique ; les mouvements du module sont dans `codes.ts`) ———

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
  { calculationIssues = [] as CalculationIssue[], lang = "fr" as Lang } = {},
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
  const t = mrrT(lang);
  const controls: SummaryControl[] = [];
  const keys = new Map<string, number>();
  for (const row of inputRows) {
    try {
      const normalized = normalizeRow(row);
      const key = `${seriesKeyOf(normalized)}\u0000${normalized.period}`;
      keys.set(key, (keys.get(key) ?? 0) + 1);
    } catch {
      controls.push({
        label: t("engine.controls.label.INVALID_LINE"),
        count: 1,
        interpretation: t("engine.controls.invalidLineInterpretation"),
        action: t("engine.controls.action.INVALID_LINE"),
      });
    }
  }
  const duplicates = [...keys.values()].reduce((acc, count) => acc + (count > 1 ? count - 1 : 0), 0);
  controls.push({
    label: t("engine.controls.label.DUPLICATE_IDENTITY"),
    count: duplicates,
    interpretation: t("engine.controls.duplicateInterpretation"),
    action: t("engine.controls.duplicateAction"),
  });
  for (const code of ["MISSING_PERIOD", "MISSING_MRR", "BRIDGE_GAP", "IDENTITY_GAP"]) {
    let count = calculationIssues.filter((issue) => issue.code === code).length;
    if (code === "BRIDGE_GAP") count = Math.max(count, monthly.filter((m) => !m.bridgeGap.eq(0)).length);
    if (code === "IDENTITY_GAP") count = Math.max(count, monthly.filter((m) => !m.identityGap.eq(0)).length);
    controls.push({
      label: t(`engine.controls.label.${code}`),
      count,
      interpretation: count === 0 ? t("engine.controls.ok") : t("engine.controls.anomaly"),
      action: t(`engine.controls.action.${code}`),
    });
  }
  return { monthly, totals, controls };
}
