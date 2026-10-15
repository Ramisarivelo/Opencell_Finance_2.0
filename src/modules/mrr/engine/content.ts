import type { MrrContent, VersionData } from "./model";

/** Contenu brut d'une version chargée (pour la recopier, la recadrer ou l'aligner sur les factures). */
export function versionToContent(data: VersionData): MrrContent {
  return {
    horizon: data.horizon,
    scenarios: data.scenarios.map((s) => ({ key: s.id, code: s.code, label: s.label })),
    lines: data.lines.map((line) => ({
      scenarioKey: line.scenarioId,
      client: line.client,
      projectCode: line.projectCode,
      projectName: line.projectName ?? null,
      product: line.product,
      startDate: line.startDate ?? null,
      frequency: line.frequency,
      vatPercent: line.vatPercent,
      origin: line.origin,
      values: line.values,
    })),
    ps: data.ps.map((row) => ({
      scenarioKey: row.scenarioId,
      client: row.client,
      projectCode: row.projectCode,
      projectName: row.projectName ?? null,
      product: row.product,
      month: row.month,
      amount: row.amount,
      vatPercent: row.vatPercent,
      source: row.source,
      sourceSheet: row.sourceSheet,
      sourceCell: row.sourceCell,
    })),
  };
}
