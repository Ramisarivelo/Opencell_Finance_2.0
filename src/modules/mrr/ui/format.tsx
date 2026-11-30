import { LockKeyhole } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useFormat } from "@/i18n/use-format";
import type { IsoMonth } from "@/lib/core/dates";
import { type Format, makeFormat } from "@/lib/core/format";
import { toDecimal } from "@/lib/core/money";
import { cn } from "@/lib/utils";
import { projectLabel } from "../engine/model";

/**
 * Affichage du module : tous les montants sont des NOMBRES ENTIERS (le calcul reste exact en
 * Decimal ; seul l'affichage arrondit). Négatif = rouge, positif = vert via les jetons de la charte.
 */

type Amount = string | number | { toString(): string } | null | undefined;

const FR = makeFormat("fr");

/**
 * Les fonctions acceptent un `Format` en dernier argument (français par défaut) ; dans un composant,
 * `useMrrFormat()` les fournit déjà liées à la langue de l'interface.
 */

/** « 527 874 » / « 527,874 » */
export function int(value: Amount, f: Format = FR): string {
  const decimal = toDecimal(value ?? null);
  if (decimal === null) return "—";
  return f.number(decimal.toDecimalPlaces(0).isZero() ? 0 : decimal, 0);
}
/** « 527 874 € » / « €527,874 » */
export function eur(value: Amount, f: Format = FR): string {
  const decimal = toDecimal(value ?? null);
  if (decimal === null) return "—";
  return f.money(decimal.toDecimalPlaces(0).isZero() ? 0 : decimal, 0);
}

/** « +1 200 € » / « +€1,200 » ; zéro sans signe. */
export function signedEur(value: Amount, f: Format = FR): string {
  const decimal = toDecimal(value ?? null);
  if (decimal === null) return "—";
  const text = eur(decimal, f);
  return decimal.gt(0) && decimal.toDecimalPlaces(0).gt(0) ? `+${text}` : text;
}

export function signClass(value: Amount): string {
  const decimal = toDecimal(value ?? null);
  if (decimal === null || decimal.toDecimalPlaces(0).eq(0)) return "text-muted-foreground";
  return decimal.gt(0) ? "text-success" : "text-destructive";
}

/** « janv. 26 » / « Jan 26 » : étiquette d'axe compacte. */
export function shortMonth(month: IsoMonth, f: Format = FR): string {
  const [y, m] = month.split("-");
  return `${f.monthName(Number(m))} ${y.slice(2)}`;
}

export const monthName = (month: IsoMonth, f: Format = FR): string => f.month(month);

/** Formats du module liés à la langue de l'interface : `const { f, eur, int } = useMrrFormat()`. */
export function bindMrrFormat(f: Format) {
  return {
    f,
    int: (value: Amount) => int(value, f),
    eur: (value: Amount) => eur(value, f),
    signedEur: (value: Amount) => signedEur(value, f),
    shortMonth: (month: IsoMonth) => shortMonth(month, f),
    monthName: (month: IsoMonth) => monthName(month, f),
  };
}

export function useMrrFormat() {
  const f = useFormat();
  return useMemo(() => bindMrrFormat(f), [f]);
}

/** Code projet en police chiffres suivi du nom : « SU-ACME-01 · Plateforme ». */
export function ProjectText({
  code,
  name,
  className,
  nameClassName,
}: {
  code: string | null | undefined;
  name?: string | null;
  className?: string;
  /** Classe du nom (ex. police réduite dans les tableaux denses). */
  nameClassName?: string;
}) {
  const label = projectLabel(code, name);
  const cleanName = label.length > (code ?? "").length ? label.slice((code ?? "").length + 3) : "";
  return (
    <span className={cn("min-w-0", className)} title={label}>
      <span className="figure">{code ?? "—"}</span>
      {cleanName && <span className={cn("text-muted-foreground", nameClassName)}> · {cleanName}</span>}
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
