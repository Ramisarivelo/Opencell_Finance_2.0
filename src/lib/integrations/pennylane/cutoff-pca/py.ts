import type { Dec } from "@/lib/core/money";
import { PD } from "@/modules/cutoff/core/parsing";

/**
 * Petites équivalences de sémantique Python utilisées par le port de
 * l'extraction PCA (vérité des valeurs, `str()`, `Decimal(str(x))`).
 */

export type JsonObject = Record<string, unknown>;

/** `isinstance(value, Mapping)` : objet simple, hors tableau. */
export function isMapping(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Vérité Python : `None`, `False`, 0, "", [] et {} sont faux. */
export function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === "") return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (Array.isArray(value)) return value.length > 0;
  if (isMapping(value)) return Object.keys(value).length > 0;
  return true;
}

/** `a or b` Python. */
export function or<T>(...values: T[]): T | undefined {
  for (const value of values) if (truthy(value)) return value;
  return values.at(-1);
}

/** `str(value)` Python pour les valeurs JSON courantes. */
export function pyStr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** `value in (None, "")`. */
export function isNoneOrEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

/** `Decimal(text)` Python : accepte NaN / Infinity ; lève si illisible. */
export function pyDecimal(text: string): Dec {
  const normalized = text.trim().replace(/_/g, "");
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(normalized)) return new PD(normalized);
  if (/^[+-]?s?nan\d*$/i.test(normalized)) return new PD(Number.NaN);
  const infinity = /^([+-]?)(inf|infinity)$/i.exec(normalized);
  if (infinity) return new PD(infinity[1] === "-" ? "-Infinity" : "Infinity");
  throw new Error(`Décimal invalide : ${text}`);
}

/** Nom du type d'erreur et statut HTTP, sans message ni corps de réponse. */
export function errorSummary(error: unknown): { type: string; httpStatus: number | null } {
  const type = error instanceof Error ? error.constructor.name || error.name : typeof error;
  const details = isMapping(error) ? (error as { details?: unknown }).details : undefined;
  const status = isMapping(details) ? details.status : undefined;
  return { type, httpStatus: typeof status === "number" ? status : null };
}

/** `urllib.parse.quote(value, safe="")`. */
export function quote(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Copie profonde de valeurs JSON. */
export function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}
