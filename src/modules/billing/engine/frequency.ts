import { norm } from "@/lib/core/text";

/** Nombre de mois facturés d'avance par périodicité (port de `referential.frequency`). */
const FREQUENCIES: Record<string, number> = {
  monthly: 1,
  quarterly: 3,
  "semi annual": 6,
  semiannual: 6,
  annual: 12,
  yearly: 12,
};

export function frequency(mode: unknown): number | null {
  return FREQUENCIES[norm(mode)] ?? null;
}

/** Libellé MRR d'une périodicité de N mois. */
export const MODE_FOR_MONTHS: Record<number, string> = {
  1: "Monthly",
  3: "Quarterly",
  6: "Semi-annual",
  12: "Annual",
};
