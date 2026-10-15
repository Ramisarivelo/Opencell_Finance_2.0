import { addDays, type IsoDate, isIsoDate } from "@/lib/core/dates";
import { D, type Dec } from "@/lib/core/money";
import { AGING_BUCKETS, type AgingBucket } from "./types";

/** Délai par défaut de la prévision : échéance + 60 jours. */
export const DEFAULT_RULE_DAYS = 60;

/** Plus grand délai accepté : la date reste dans la plage de dates de Python (an 9999). */
const MAX_DATE: IsoDate = "9999-12-31";

/**
 * Date métier (port de `business_date`) : chaîne ISO `YYYY-MM-DD` valide, sinon `null`.
 * Les nombres (numéros de série) ne sont pas des dates.
 */
export function businessDate(value: unknown): IsoDate | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return isIsoDate(text) ? text : null;
}

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Nombre décimal strict (port de `number`) : `Decimal(str(value))` fini, sinon `null`.
 * Pas de virgule française ni de pourcentage : ce sont des valeurs d'API.
 */
export function parseNumber(value: unknown): Dec | null {
  if (typeof value === "number") return Number.isFinite(value) ? new D(String(value)) : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  return NUMBER.test(text) ? new D(text) : null;
}

/** Prévision locale : échéance + délai en jours (entier positif ou nul). */
export function expectedDate(due: unknown, days: unknown = DEFAULT_RULE_DAYS): IsoDate {
  const date = businessDate(due);
  if (date === null) throw new Error("Échéance absente ou invalide.");
  if (typeof days !== "number" || !Number.isInteger(days) || days < 0) {
    throw new Error("Le délai doit être un nombre entier positif ou nul de jours.");
  }
  // Au-delà de ~8 000 ans, la date sort de toute plage représentable.
  if (days > 3_000_000) throw new Error("Le délai dépasse la plage de dates autorisée.");
  const result = addDays(date, days);
  if (result > MAX_DATE || !isIsoDate(result)) {
    throw new Error("Le délai dépasse la plage de dates autorisée.");
  }
  return result;
}

/** Tranche d'ancienneté du retard. */
export function agingBucket(days: number): AgingBucket {
  if (days <= 30) return AGING_BUCKETS[0];
  if (days <= 60) return AGING_BUCKETS[1];
  if (days <= 90) return AGING_BUCKETS[2];
  if (days <= 180) return AGING_BUCKETS[3];
  return AGING_BUCKETS[4];
}

/** Montant normalisé sans zéros superflus (« 60.00 » → « 60 »), comme `Decimal.normalize()`. */
export function normalizedAmount(value: unknown): string {
  const decimal = typeof value === "string" || typeof value === "number" ? parseNumber(value) : null;
  if (decimal === null) throw new Error(`Montant invalide : ${String(value)}`);
  return decimal.toFixed();
}
