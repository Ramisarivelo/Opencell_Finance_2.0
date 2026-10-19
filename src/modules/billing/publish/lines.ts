import { D, toDecimal } from "@/lib/core/money";
import { type ColumnKey, type ForecastRow, REVENUE_COLUMNS } from "../engine/forecast/types";
import type { RevenueLineInput } from "./repository";

/** Lignes par appel serveur : ~500 lignes ≈ 0,4 Mo de JSON, bien sous les 4 Mo des actions. */
export const CLIENT_CHUNK = 500;

function normalize(value: string | null, type: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (type === "money") return toDecimal(value)?.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2) ?? null;
  if (type === "rate") return toDecimal(value)?.toDecimalPlaces(6, D.ROUND_HALF_UP).toFixed(6) ?? null;
  return value;
}

/** Ligne de forecast (éventuellement modifiée) → ligne de table, numérotée à partir de 1. */
export function toRevenueLine(row: ForecastRow, lineNo: number, edited: boolean): RevenueLineInput {
  const out: Record<string, unknown> = { lineNo, scenario: row.scenario, edited };
  for (const column of REVENUE_COLUMNS)
    out[column.key as ColumnKey] = normalize(row[column.key], column.type);
  return out as RevenueLineInput;
}

export function chunk<T>(items: T[], size = CLIENT_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
