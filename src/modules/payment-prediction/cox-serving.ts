import { addDays, diffDays, isIsoDate } from "@/lib/core/dates";
import artifact from "./artifacts/cox-serving.json";
import type { DatabaseHistoryInvoice } from "./source-mapper";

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
function median(values: number[]): number {
  return values.length ? values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] : 0;
}

export function coxFeatures(
  history: readonly DatabaseHistoryInvoice[],
  clientId: string,
  category: string | null,
  invoiceDate: string,
  closingDate: string,
): CoxFeatures {
  const paid = history.filter(
    (row) =>
      row.clientId === clientId &&
      row.paymentStatus === "Paid" &&
      row.datePaid &&
      row.invoiceDate <= closingDate &&
      row.datePaid <= closingDate,
  );
  const delays = paid.map((row) => diffDays(row.invoiceDate, row.datePaid as string));
  const recent = paid
    .filter((row) => diffDays(row.invoiceDate, closingDate) <= 365)
    .map((row) => diffDays(row.invoiceDate, row.datePaid as string));
  const categoryPaid = history.filter(
    (row) =>
      row.revenueCategory === category &&
      row.paymentStatus === "Paid" &&
      row.datePaid &&
      row.datePaid <= closingDate,
  );
  const all = delays.length ? delays : [0];
  const recentMedian = recent.length
    ? recent.reduce((sum, value) => sum + value, 0) / recent.length
    : median([...all]);
  const allMedian = median([...all]);
  const p = invoiceDate.split("-").map(Number);
  const month = p[1] ?? 1;
  return {
    history_available: delays.length ? 1 : 0,
    client_n_prior_observed: delays.length,
    client_prior_median_delay: allMedian,
    client_prior_delay_trend: recentMedian - allMedian,
    category_n_prior_observed: categoryPaid.length,
    category_prior_median_delay: categoryPaid.length
      ? median(categoryPaid.map((row) => diffDays(row.invoiceDate, row.datePaid as string)))
      : allMedian,
    invoice_month: month,
    invoice_quarter: Math.ceil(month / 3),
    invoice_weekday: 0,
    invoice_day_of_month: p[2] ?? 1,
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
