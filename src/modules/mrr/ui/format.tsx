import { LockKeyhole } from "lucide-react";
import type { ReactNode } from "react";
import type { IsoMonth } from "@/lib/core/dates";
import { frMonth, frNumber } from "@/lib/core/format";
import { toDecimal } from "@/lib/core/money";
import { cn } from "@/lib/utils";
import { projectLabel } from "../engine/model";

/**
 * Affichage du module : tous les montants sont des NOMBRES ENTIERS (le calcul reste exact en
 * Decimal ; seul l'affichage arrondit). Négatif = rouge, positif = vert via les jetons de la charte.
 */

type Amount = string | number | { toString(): string } | null | undefined;

/** « 527 874 » */
export function int(value: Amount): string {
  const decimal = toDecimal(value ?? null);
  if (decimal === null) return "—";
  return frNumber(decimal.toDecimalPlaces(0).isZero() ? 0 : decimal, 0);
}
/** « 527 874 € » */
export function eur(value: Amount): string {
  const text = int(value);
  return text === "—" ? text : `${text} €`;
}

/** « +1 200 € » / « −500 € » ; zéro sans signe. */
export function signedEur(value: Amount): string {
  const decimal = toDecimal(value ?? null);
  if (decimal === null) return "—";
  const text = eur(decimal);
  return decimal.gt(0) && decimal.toDecimalPlaces(0).gt(0) ? `+${text}` : text;
}

export function signClass(value: Amount): string {
  const decimal = toDecimal(value ?? null);
  if (decimal === null || decimal.toDecimalPlaces(0).eq(0)) return "text-muted-foreground";
  return decimal.gt(0) ? "text-success" : "text-destructive";
}

/** « janv. 26 » : étiquette d'axe compacte. */
export function shortMonth(month: IsoMonth): string {
  const [y, m] = month.split("-");
  const names = [
    "janv.",
    "févr.",
    "mars",
    "avr.",
    "mai",
    "juin",
    "juil.",
    "août",
    "sept.",
    "oct.",
    "nov.",
    "déc.",
  ];
  return `${names[Number(m) - 1]} ${y.slice(2)}`;
}

export const monthName = (month: IsoMonth): string => frMonth(month);

/** Code projet en police chiffres suivi du nom : « SU-ACME-01 · Plateforme ». */
export function ProjectText({
  code,
  name,
  className,
}: {
  code: string | null | undefined;
  name?: string | null;
  className?: string;
}) {
  const label = projectLabel(code, name);
  const cleanName = label.length > (code ?? "").length ? label.slice((code ?? "").length + 3) : "";
  return (
    <span className={cn("min-w-0", className)} title={label}>
      <span className="figure">{code ?? "—"}</span>
      {cleanName && <span className="text-muted-foreground"> · {cleanName}</span>}
    </span>
  );
}

/** Mois réel verrouillé. */
export function LockedMark({ children }: { children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 text-muted-foreground">
      <LockKeyhole className="size-3" aria-hidden strokeWidth={1.8} />
      {children}
    </span>
  );
}
