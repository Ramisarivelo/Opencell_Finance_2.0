import type { Format } from "@/lib/core/format";
import { vatPercent } from "../core/vat";

/** Style commun des champs de formulaire (champs natifs, comme le module Accès). */
export const FIELD =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60";

/** « 20 % », « 5,5 % » ou « — » : taux (ratio décimal) dans la langue de l'interface. */
export function vatLabel(ratio: string | null | undefined, f: Format): string {
  const percent = vatPercent(ratio);
  return percent === null ? "—" : `${f.number(percent, percent.includes(".") ? 1 : 0)} %`;
}

/** Valeur de saisie d'un ratio : « 0.2 » → « 20 ». */
export function vatInput(ratio: string | null | undefined): string {
  return vatPercent(ratio) ?? "";
}

/** Saisie vide → `null` ; sinon texte nettoyé. */
export function orNull(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}

/** Nombre entier saisi, ou `null` si vide ou illisible. */
export function intOrNull(value: string): number | null {
  const text = value.trim();
  if (text === "") return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 0 ? n : null;
}
