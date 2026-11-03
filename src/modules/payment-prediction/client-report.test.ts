import { describe, expect, it } from "vitest";
import type { PaymentDelayPrediction } from "./calculation";
import { buildPaymentDelayReport } from "./client-report";

const prediction = (patch: Partial<PaymentDelayPrediction> = {}): PaymentDelayPrediction => ({
  eventId: "event-1",
  scenario: "BC",
  invoiceId: "forecast-1",
  clientId: "acme",
  clientLabel: "ACME SA",
  revenueCategory: "Software",
  delayDays: 20,
  interval: { lowerDays: 10, upperDays: 30, level: 0.5 },
  method: "CATEGORY_MEDIAN",
  paymentCount: 2,
  confidence: "low",
  reason: "Repli catégorie.",
  ...patch,
});

describe("rapport client de prévision", () => {
  it("fusionne les scénarios, garde une ligne client-catégorie et compte les clients distincts", () => {
    const report = buildPaymentDelayReport([
      prediction({ scenario: "BC" }),
      prediction({ scenario: "SF", invoiceId: "forecast-sf" }),
      prediction({ eventId: "event-2", scenario: "BC", invoiceId: "forecast-2" }),
    ]);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({ clientId: "acme", category: "Software", delayDays: 20 });
    expect(report.rows[0].eventCount).toBe(2);
    expect(report.summary).toMatchObject({
      clientsCovered: 1,
      uniqueEvents: 2,
      globalMedianDelayDays: 20,
      methodCounts: { CLIENT_MEDIAN: 0, CATEGORY_MEDIAN: 1, GLOBAL_MEDIAN: 0 },
    });
  });

  it("conserve des lignes distinctes quand un client a plusieurs catégories", () => {
    const report = buildPaymentDelayReport([
      prediction({ eventId: "software", revenueCategory: "Software", delayDays: 20 }),
      prediction({
        eventId: "services",
        revenueCategory: "Services",
        delayDays: 45,
        method: "GLOBAL_MEDIAN",
      }),
    ]);
    expect(report.rows.map((row) => row.category)).toEqual(["Services", "Software"]);
    expect(report.summary.clientsCovered).toBe(1);
    expect(report.summary.methodCounts).toMatchObject({ CATEGORY_MEDIAN: 1, GLOBAL_MEDIAN: 1 });
  });

  it("calcule la médiane globale sur les événements distincts et non sur leurs scénarios", () => {
    const report = buildPaymentDelayReport([
      prediction({ eventId: "early", delayDays: 10 }),
      prediction({ eventId: "early", scenario: "SF", delayDays: 10 }),
      prediction({ eventId: "late", clientId: "beta", delayDays: 40 }),
    ]);
    expect(report.summary).toMatchObject({ uniqueEvents: 2, globalMedianDelayDays: 25 });
  });

  it("refuse un événement dont les scénarios ont des estimations différentes", () => {
    expect(() =>
      buildPaymentDelayReport([
        prediction({ scenario: "BC", delayDays: 20 }),
        prediction({ scenario: "SF", delayDays: 21 }),
      ]),
    ).toThrow("Les scénarios d'un même événement ont des estimations différentes.");
  });

  it("rapporte la médiane des estimations Cox d'un même client sans lever d'erreur", () => {
    const cox = (eventId: string, delayDays: number, lowerDays: number, upperDays: number) =>
      prediction({
        eventId,
        method: "COX",
        delayDays,
        interval: { lowerDays, upperDays, level: 0.5 },
        reason: "Comportement client en évolution ; estimation Cox.",
      });
    const report = buildPaymentDelayReport([
      cox("jan", 40, 28, 56),
      cox("feb", 49, 35, 63),
      cox("mar", 56, 42, 70),
    ]);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      method: "COX",
      delayDays: 49,
      lowerDays: 35,
      upperDays: 63,
      eventCount: 3,
    });
    expect(report.summary.methodCounts.COX).toBe(1);
  });

  it("sépare les méthodes d'un même client et d'une même catégorie", () => {
    const report = buildPaymentDelayReport([
      prediction({ eventId: "a", method: "COX", delayDays: 40 }),
      prediction({ eventId: "b", method: "CATEGORY_MEDIAN", delayDays: 20 }),
    ]);
    expect(report.rows.map((row) => row.method).sort()).toEqual(["CATEGORY_MEDIAN", "COX"]);
  });
});
