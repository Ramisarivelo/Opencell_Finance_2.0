import type { Dec } from "@/lib/core/money";
import type { CellRaw, DetectionResult } from "./detection";
import { parseDate } from "./parsing";
import type { CellValue } from "./types";

/** Conversions des valeurs détectées vers les cellules texte de la grille. */

export function rawText(value: CellRaw | undefined): CellValue {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return parseDate(value);
  if (typeof value === "boolean") return value ? "VRAI" : "FAUX";
  const text = String(value);
  return text === "" ? null : text;
}

export function decText(value: Dec | null): CellValue {
  return value === null ? null : value.toFixed();
}

export function textOrNull(value: string): CellValue {
  return value === "" ? null : value;
}

export function sourceLabel(detection: DetectionResult, override?: string): string {
  return `Import : ${override ?? detection.sourceName}`;
}

/** Rapport d'import lisible (feuille « *_Import_Rapport » de l'export « deux feuilles »). */
export function importReport(detection: DetectionResult, warnings: string[], rowCount: number) {
  return {
    Fichier: detection.sourceName,
    Feuille: detection.sheetName,
    "En-tête": detection.headerRow,
    "Lignes importées": rowCount,
    "Mapping et confiance": Object.fromEntries(
      Object.entries(detection.mapping).map(([key, item]) => [
        key,
        { colonne: item.columnName, confiance: Math.round(item.confidence * 100) / 100 },
      ]),
    ),
    "Lignes ignorées": detection.ignoredRows,
    Alertes: [...detection.alerts, ...warnings],
  };
}
