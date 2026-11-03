import { describe, expect, it } from "vitest";
import { addDays } from "@/lib/core/dates";
import { calculatePaymentDelays, type PaymentDelayMethod } from "./calculation";
import type { DatabaseForecastEvent, DatabaseHistoryInvoice } from "./source-mapper";

const CLOSING = "2026-06-30";
const CATEGORY = "Software";
const history = (
  id: string,
  clientId: string,
  delayDays: number,
  revenueCategory = CATEGORY,
  patch: Partial<DatabaseHistoryInvoice> = {},
): DatabaseHistoryInvoice => ({
  source: "Legacy",
  invoiceId: id,
  clientId,
  invoiceDate: "2026-01-01",
  datePaid: addDays("2026-01-01", delayDays),
  paymentStatus: "Paid",
  revenueCategory,
  lineCount: 1,
  ...patch,
});
const forecast = (patch: Partial<DatabaseForecastEvent> = {}): DatabaseForecastEvent => ({
  eventId: "event-1",
  scenario: "BC",
  clientId: "acme",
  invoiceId: "forecast-1",
  invoiceDate: "2026-10-01",
  revenueCategory: CATEGORY,
  paymentTerms: "30 jours",
  ...patch,
});
const estimate = (historicalInvoices: DatabaseHistoryInvoice[], forecastEvents = [forecast()]) =>
  calculatePaymentDelays({ closingDate: CLOSING, historicalInvoices, forecastEvents }).predictions;

function sample(clientId: string, delays: number[], category = CATEGORY) {
  return delays.map((delay, index) => history(`${clientId}-${index}`, clientId, delay, category));
}

describe("calcul pur des délais de paiement", () => {
  it("utilise la médiane client dès cinq paiements et les quantiles linéaires", () => {
    const result = estimate(sample("Été & Co", [10, 20, 30, 40, 50]), [forecast({ clientId: "ete & co" })]);
    expect(result[0]).toMatchObject({
      clientId: "ete co",
      method: "CLIENT_MEDIAN",
      delayDays: 30,
      paymentCount: 5,
      interval: { lowerDays: 20, upperDays: 40, level: 0.5 },
    });
  });

  it("replie quatre paiements sur la catégorie lorsqu'elle a cinq observations", () => {
    const historical = [...sample("acme", [10, 20, 30, 40]), ...sample("other", [15, 25, 35, 45, 55])];
    const result = estimate(historical);
    expect(result[0]).toMatchObject({ method: "CATEGORY_MEDIAN", paymentCount: 4, confidence: "low" });
    expect(result[0].interval).not.toBeNull();
  });

  it("ignore les conditions de paiement dans le repli catégorie", () => {
    const historical = [...sample("acme", [10, 20, 30, 40]), ...sample("other", [15, 25, 35, 45, 55])];
    const result = estimate(historical, [
      forecast({ paymentTerms: "30 jours" }),
      forecast({ scenario: "SF", invoiceId: "forecast-sf", paymentTerms: "90 jours" }),
    ]);

    expect(result.map(({ method }) => method)).toEqual(["CATEGORY_MEDIAN", "CATEGORY_MEDIAN"]);
    expect(result[0].delayDays).toBe(result[1].delayDays);
  });

  it("replie sur le global si la catégorie a moins de cinq observations", () => {
    const historical = [...sample("acme", [20], "Rare"), ...sample("other", [10, 20, 30, 40, 50], "Common")];
    const result = estimate(historical, [forecast({ revenueCategory: "Rare" })]);
    expect(result[0]).toMatchObject({ method: "GLOBAL_MEDIAN", paymentCount: 1, confidence: "low" });
    expect(result[0].interval).not.toBeNull();
  });

  it("applique le repli catégorie à un nouveau client", () => {
    const result = estimate(sample("other", [10, 20, 30, 40, 50]), [forecast({ clientId: "new-client" })]);
    expect(result[0]).toMatchObject({ method: "CATEGORY_MEDIAN", paymentCount: 0, confidence: "low" });
    expect(result[0].interval).not.toBeNull();
  });

  it("ne compte qu'une fois une facture contenant plusieurs lignes", () => {
    const invoices = sample("acme", [10, 20, 30, 40, 50]);
    const result = estimate([...invoices, { ...invoices[0], lineCount: 3 }]);
    expect(result[0]).toMatchObject({ method: "CLIENT_MEDIAN", paymentCount: 5, delayDays: 30 });
  });

  it("attribue le même délai à un événement présent dans plusieurs scénarios", () => {
    const result = estimate(sample("acme", [10, 20, 30, 40, 50]), [
      forecast({ scenario: "BC" }),
      forecast({ scenario: "SF", invoiceId: "forecast-sf" }),
    ]);
    expect(result).toHaveLength(2);
    expect(result[0].delayDays).toBe(result[1].delayDays);
    expect(result[0].interval).toEqual(result[1].interval);
  });

  it("n'utilise pas les paiements postérieurs à l'arrêté", () => {
    const historical = [
      ...sample("acme", [10, 20, 30, 40]),
      history("future-payment", "acme", 90, CATEGORY, { datePaid: "2026-07-01" }),
      ...sample("other", [15, 25, 35, 45, 55]),
    ];
    const result = estimate(historical);
    expect(result[0]).toMatchObject({ method: "CATEGORY_MEDIAN", paymentCount: 4 });
  });

  it("renseigne la fourchette pour chaque méthode disponible", () => {
    const cases: {
      historical: DatabaseHistoryInvoice[];
      clientId: string;
      category?: string;
      method: PaymentDelayMethod;
    }[] = [
      { historical: sample("acme", [10, 20, 30, 40, 50]), clientId: "acme", method: "CLIENT_MEDIAN" },
      {
        historical: [...sample("acme", [10]), ...sample("other", [10, 20, 30, 40, 50])],
        clientId: "acme",
        method: "CATEGORY_MEDIAN",
      },
      {
        historical: [...sample("acme", [10], "Rare"), ...sample("other", [10, 20, 30, 40, 50], "Common")],
        clientId: "acme",
        category: "Rare",
        method: "GLOBAL_MEDIAN",
      },
    ];
    for (const testCase of cases) {
      const result = estimate(testCase.historical, [
        forecast({ clientId: testCase.clientId, revenueCategory: testCase.category ?? CATEGORY }),
      ]);
      expect(result[0].method).toBe(testCase.method);
      expect(result[0].interval).toMatchObject({ level: 0.5 });
    }
  });

  it("sélectionne Cox pour un client sous le seuil dont le délai récent évolue d'au moins 7 jours", () => {
    const historical = [
      history("old", "acme", 10, CATEGORY, { invoiceDate: "2024-01-01", datePaid: "2024-01-11" }),
      history("recent-1", "acme", 30),
      history("recent-2", "acme", 50),
      history("recent-3", "acme", 50),
      ...sample("other", [15, 25, 35, 45, 55]),
    ];
    const result = estimate(historical);
    expect(result[0].method).toBe("COX");
    expect(result[0].paymentCount).toBe(4);
    expect(result[0].interval.lowerDays).toBeLessThanOrEqual(result[0].delayDays);
    expect(result[0].delayDays).toBeLessThanOrEqual(result[0].interval.upperDays);
  });

  it("n'utilise pas Cox sans évolution ni avec moins de trois paiements récents", () => {
    const stable = [...sample("acme", [10, 10, 50, 50]), ...sample("other", [15, 25, 35, 45, 55])];
    expect(estimate(stable)[0].method).toBe("CATEGORY_MEDIAN");
    const fewRecent = [
      history("old-1", "acme", 10, CATEGORY, { invoiceDate: "2024-01-01", datePaid: "2024-01-11" }),
      history("old-2", "acme", 10, CATEGORY, { invoiceDate: "2024-02-01", datePaid: "2024-02-11" }),
      history("recent-1", "acme", 80),
      history("recent-2", "acme", 80),
      ...sample("other", [15, 25, 35, 45, 55]),
    ];
    expect(estimate(fewRecent)[0].method).toBe("CATEGORY_MEDIAN");
  });

  it("repli global quand la catégorie du prévisionnel est absente, même avec évolution", () => {
    const historical = [
      history("old", "acme", 10, CATEGORY, { invoiceDate: "2024-01-01", datePaid: "2024-01-11" }),
      history("recent-1", "acme", 30),
      history("recent-2", "acme", 50),
      history("recent-3", "acme", 50),
      ...sample("other", [15, 25, 35, 45, 55]),
    ];
    const result = estimate(historical, [forecast({ revenueCategory: null })]);
    expect(result[0].method).toBe("GLOBAL_MEDIAN");
    expect(result[0].reason).toContain("Catégorie");
  });
});
