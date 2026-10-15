import type { IssueSeverity, SourceIssue } from "@/lib/contracts/billing-source";
import { type IsoDate, isIsoDate, makeDate } from "@/lib/core/dates";
import { toDecimal } from "@/lib/core/money";
import type { GridValue } from "./grid";

/**
 * Outils communs aux lecteurs MRR (port des aides de `mrr_reader.py`).
 * Aucune règle de facturation ici : uniquement de la lecture et du contrôle.
 */

/** Espaces et caractères invisibles normalisés, sans changer le sens. */
export function clean(value: unknown): string {
  return String(value).normalize("NFKC").replace(/[﻿​]/g, "").replace(/\s+/g, " ").trim();
}

/** Libellé comparable : sans casse, tirets ni soulignés. */
export function label(value: unknown): string {
  const text =
    value === null || value === undefined || value === "" || value === 0 || value === false ? "" : value;
  return clean(clean(text).toLowerCase().replace(/[-_]+/g, " "));
}

export function missing(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return clean(value) === "";
  if (typeof value === "number") return Number.isNaN(value);
  return false;
}

/** Texte nettoyé si chaîne, sinon valeur brute (dimensions d'une ligne). */
export function dimension(value: GridValue): GridValue {
  return typeof value === "string" ? clean(value) : value;
}

/** Date typée ou texte explicite AAAA-MM-JJ / JJ/MM/AAAA ; jamais de numéro de série deviné. */
export function readDate(value: unknown): IsoDate | null {
  if (missing(value)) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return makeDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (typeof value !== "string") return null;
  const text = clean(value);
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (match) {
    const iso = makeDate(Number(match[1]), Number(match[2]), Number(match[3]));
    return isIsoDate(iso) ? iso : null;
  }
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (match) {
    const iso = makeDate(Number(match[3]), Number(match[2]), Number(match[1]));
    return isIsoDate(iso) ? iso : null;
  }
  return null;
}

/** Nombre sans ambiguïté (pas de devise ni de séparateur de milliers), en chaîne décimale. */
export function readNumber(value: unknown): string | null {
  if (typeof value === "boolean" || missing(value)) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return toDecimal(value)?.toString() ?? null;
  }
  if (typeof value === "string") {
    const text = clean(value);
    if (/^[+-]?\d+(?:[.,]\d+)?$/.test(text)) return toDecimal(text.replace(",", "."))?.toString() ?? null;
  }
  return null;
}

export type ReaderIssue = SourceIssue & {
  /** Nombre d'occurrences regroupées et emplacements concernés. */
  count?: number;
  locations?: { row: number | null; cell: string | null }[];
};

export function issue(
  code: string,
  message: string,
  options: {
    severity?: IssueSeverity;
    sheet?: string | null;
    row?: number | null;
    field?: string | null;
    cell?: string | null;
  } = {},
): ReaderIssue {
  const severity = options.severity ?? "ERROR";
  return {
    severity,
    code,
    message,
    blocking: severity === "ERROR",
    sheet: options.sheet ?? null,
    row: options.row ?? null,
    field: options.field ?? null,
    cell: options.cell ?? null,
  };
}

/** Regroupe les messages identiques en gardant chaque emplacement concerné. */
export function groupIssues(issues: ReaderIssue[]): ReaderIssue[] {
  const groups = new Map<string, ReaderIssue>();
  for (const item of issues) {
    const key = JSON.stringify([
      item.severity,
      item.code,
      item.sheet ?? null,
      item.field ?? null,
      item.message,
    ]);
    let group = groups.get(key);
    if (!group) {
      group = {
        severity: item.severity,
        code: item.code,
        sheet: item.sheet ?? null,
        field: item.field ?? null,
        message: item.message,
        blocking: item.severity === "ERROR",
        count: 0,
        locations: [],
      };
      groups.set(key, group);
    }
    group.count = (group.count ?? 0) + 1;
    if ((item.row ?? null) !== null || (item.cell ?? null) !== null) {
      group.locations?.push({ row: item.row ?? null, cell: item.cell ?? null });
    }
  }
  return [...groups.values()];
}

/** Représentation façon `repr` Python d'une valeur source, pour les messages d'alignement. */
export function repr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value instanceof Date) return readDate(value) ?? "None";
  if (typeof value === "string") return `'${value}'`;
  return String(value);
}

/** Valeur comparable (dates en ISO) pour les clés de doublons et d'alignement. */
export function comparable(value: unknown): string | number | boolean | null {
  if (missing(value)) return null;
  if (value instanceof Date) return readDate(value);
  return value as string | number | boolean;
}
