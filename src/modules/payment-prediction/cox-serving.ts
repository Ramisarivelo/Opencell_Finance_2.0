import { addDays, diffDays, isIsoDate, parts, toEpochDay } from "@/lib/core/dates";
import artifact from "./artifacts/cox-serving.json";

export type CoxPoint = { timeDays: number; survival: number };
export type CoxFeatures = Record<string, number>;
export type CoxEstimate = { delayDays: number; lowerDays: number; upperDays: number; features: CoxFeatures };

type Artifact = {
  coefficients: Record<string, number>;
  baseline: CoxPoint[];
  approval: { publicationAuthorized: boolean };
};
const MODEL = artifact as Artifact;

function score(features: CoxFeatures): number {
  return Object.entries(MODEL.coefficients).reduce(
    (sum, [key, coefficient]) => sum + coefficient * (features[key] ?? 0),
    0,
  );
}
function survival(point: CoxPoint, linearPredictor: number): number {
  return point.survival ** Math.exp(Math.max(-50, Math.min(50, linearPredictor)));
}
function crossing(linearPredictor: number, level: number): number | null {
  return MODEL.baseline.find((point) => survival(point, linearPredictor) <= level)?.timeDays ?? null;
}
/** Médiane au sens pandas : moyenne des deux valeurs centrales quand l'effectif est pair. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Facture payée unique (une par facture, client et catégorie déjà normalisés). */
export type CoxHistoryInvoice = {
  clientId: string;
  invoiceDate: string;
  datePaid: string;
  delayDays: number;
  revenueCategory: string | null;
};

/** Lundi = 0, comme `dt.weekday` de pandas (le 1970-01-01 était un jeudi). */
function weekday(date: string): number {
  return (((toEpochDay(date) + 3) % 7) + 7) % 7;
}

/**
 * Variables du modèle, calculées à l'arrêté sans information postérieure. Définitions identiques à
 * `features.py` : fenêtre récente de 365 jours avant l'arrêté, tendance = médiane récente − médiane
 * de tous les délais connus.
 */
export function coxFeatures(
  history: readonly CoxHistoryInvoice[],
  clientId: string,
  category: string | null,
  invoiceDate: string,
  closingDate: string,
): CoxFeatures {
  const paid = history.filter((row) => row.invoiceDate <= closingDate && row.datePaid <= closingDate);
  const own = paid.filter((row) => row.clientId === clientId);
  const delays = own.map((row) => row.delayDays);
  const recent = own
    .filter((row) => diffDays(row.invoiceDate, closingDate) <= 365)
    .map((row) => row.delayDays);
  const categoryDelays = category
    ? paid.filter((row) => row.revenueCategory === category).map((row) => row.delayDays)
    : [];
  const allMedian = delays.length ? median(delays) : Number.NaN;
  const trend = recent.length && delays.length ? median(recent) - allMedian : Number.NaN;
  return coxFeaturesFromStats(
    {
      clientN: delays.length,
      clientMedian: allMedian,
      recentN: recent.length,
      trend,
      categoryN: categoryDelays.length,
      categoryMedian: categoryDelays.length ? median(categoryDelays) : Number.NaN,
    },
    invoiceDate,
  );
}

/** Statistiques d'historique d'un client (et de sa catégorie) à l'arrêté, sans les lignes de facture. */
export type CoxStats = {
  clientN: number;
  clientMedian: number;
  recentN: number;
  trend: number;
  categoryN: number;
  categoryMedian: number;
};

/** Variables du modèle à partir de statistiques déjà calculées (facturation : pas d'historique complet côté client). */
export function coxFeaturesFromStats(stats: CoxStats, invoiceDate: string): CoxFeatures {
  const month = parts(invoiceDate).month;
  return {
    // Hors modèle : sert seulement à l'admissibilité (au moins trois paiements récents).
    client_recent_n_observed: stats.recentN,
    history_available: stats.clientN ? 1 : 0,
    client_n_prior_observed: stats.clientN,
    client_prior_median_delay: stats.clientMedian,
    client_prior_delay_trend: stats.trend,
    category_n_prior_observed: stats.categoryN,
    category_prior_median_delay: stats.categoryMedian,
    invoice_month: month,
    invoice_quarter: Math.ceil(month / 3),
    invoice_weekday: weekday(invoiceDate),
    invoice_day_of_month: parts(invoiceDate).day,
  };
}

export function predictCox(features: CoxFeatures): CoxEstimate | null {
  if (MODEL.approval.publicationAuthorized) throw new Error("COX_ARTIFACT_PUBLICATION_STATE_INVALID");
  const lp = score(features);
  const lowerDays = crossing(lp, 0.75);
  const delayDays = crossing(lp, 0.5);
  const upperDays = crossing(lp, 0.25);
  if (lowerDays === null || delayDays === null || upperDays === null) return null;
  return { delayDays, lowerDays, upperDays, features };
}

export function coxArtifactParity(features: CoxFeatures, expected: CoxEstimate): boolean {
  const actual = predictCox(features);
  return (
    !!actual &&
    actual.delayDays === expected.delayDays &&
    actual.lowerDays === expected.lowerDays &&
    actual.upperDays === expected.upperDays
  );
}

export function coxPredictionDate(invoiceDate: string, estimate: CoxEstimate) {
  if (!isIsoDate(invoiceDate)) throw new Error("COX_INVOICE_DATE_INVALID");
  return {
    predictedDate: addDays(invoiceDate, estimate.delayDays),
    lowerDate: addDays(invoiceDate, estimate.lowerDays),
    upperDate: addDays(invoiceDate, estimate.upperDays),
  };
}
