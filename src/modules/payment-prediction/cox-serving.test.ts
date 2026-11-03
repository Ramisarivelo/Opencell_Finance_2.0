import { expect, it } from "vitest";
import {
  type CoxFeatures,
  type CoxHistoryInvoice,
  coxArtifactParity,
  coxFeatures,
  coxPredictionDate,
  predictCox,
} from "./cox-serving";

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

const paid = (
  clientId: string,
  invoiceDate: string,
  delayDays: number,
  category = "license",
): CoxHistoryInvoice => ({
  clientId,
  invoiceDate,
  datePaid: new Date(Date.parse(`${invoiceDate}T00:00:00Z`) + delayDays * 86_400_000)
    .toISOString()
    .slice(0, 10),
  delayDays,
  revenueCategory: category,
});

it("calcule les variables comme features.py : médiane vraie, tendance sur 365 jours, jour de semaine", () => {
  const history = [
    paid("a", "2025-01-10", 20),
    paid("a", "2025-02-10", 40),
    paid("a", "2026-06-10", 50),
    paid("a", "2026-07-10", 60),
    paid("b", "2026-05-10", 10),
  ];
  // 2026-10-30 est un vendredi (lundi = 0).
  const f = coxFeatures(history, "a", "license", "2026-10-30", "2026-10-29");
  expect(f.client_n_prior_observed).toBe(4);
  expect(f.client_prior_median_delay).toBe(45);
  expect(f.client_prior_delay_trend).toBe(55 - 45);
  expect(f.category_n_prior_observed).toBe(5);
  expect(f.category_prior_median_delay).toBe(40);
  expect(f.invoice_weekday).toBe(4);
  expect(f.invoice_month).toBe(10);
  expect(f.invoice_quarter).toBe(4);
  expect(f.invoice_day_of_month).toBe(30);
});

it("ignore les paiements postérieurs à l'arrêté", () => {
  const history = [paid("a", "2026-01-01", 20), paid("a", "2026-09-01", 90)];
  const f = coxFeatures(history, "a", "license", "2026-11-01", "2026-10-01");
  expect(f.client_n_prior_observed).toBe(1);
  expect(f.client_prior_median_delay).toBe(20);
});
