import { expect, it } from "vitest";
import { type CoxFeatures, coxArtifactParity, coxPredictionDate, predictCox } from "./cox-serving";

const features: CoxFeatures = {
  history_available: 1,
  client_n_prior_observed: 3,
  client_prior_median_delay: 42,
  client_prior_delay_trend: 9,
  category_n_prior_observed: 12,
  category_prior_median_delay: 30,
  invoice_month: 10,
  invoice_quarter: 4,
  invoice_weekday: 0,
  invoice_day_of_month: 15,
};

it("charge l'artefact Cox réel et produit une médiane et P25–P75", () => {
  const estimate = predictCox(features);
  expect(estimate).not.toBeNull();
  expect(estimate?.lowerDays).toBeLessThanOrEqual(estimate?.delayDays ?? Infinity);
  expect(estimate?.delayDays).toBeLessThanOrEqual(estimate?.upperDays ?? Infinity);
  expect(estimate && coxArtifactParity(features, estimate)).toBe(true);
});

it("convertit les délais Cox en dates ISO sans utiliser Date paid", () => {
  const estimate = predictCox(features);
  expect(estimate).not.toBeNull();
  const dates = coxPredictionDate("2026-10-15", estimate as NonNullable<typeof estimate>);
  expect(dates.predictedDate).toMatch(/^2026-/);
  expect(dates.lowerDate <= dates.predictedDate).toBe(true);
  expect(dates.predictedDate <= dates.upperDate).toBe(true);
});
