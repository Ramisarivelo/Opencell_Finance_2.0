import { describe, expect, it } from "vitest";
import { mapPredictionSources } from "./source-mapper";
import { type RawRow, rowsHash } from "./source-rows";
import { CLIENTS, CLOSING, raw } from "./source-test-fixtures";

const context = {
  runId: "11111111-1111-4111-8111-111111111111",
  closingDate: CLOSING,
  modelVersion: "SYNTHETIC-TEST",
  rulesVersion: "SYNTHETIC-TEST",
  featureVersion: "SYNTHETIC-TEST",
  extractedAt: "2026-09-30T12:00:00Z",
};
const history = (overrides: RawRow = {}) =>
  raw({
    Source: "Legacy",
    TransType: "Invoice",
    "Invoice date": "2026-08-01",
    "Date paid": "2026-08-31",
    "Payment status": "Paid",
    ...overrides,
  });
function map(h: RawRow[] = [], f: RawRow[] = [], clients = CLIENTS) {
  const scope = (rows: RawRow[]) => ({
    rows,
    expectedRows: rows.length,
    receivedRows: rows.length,
    partitions: 1,
    sha256: rowsHash(rows),
  });
  return mapPredictionSources({ history: scope(h), forecast: scope(f) }, context, clients);
}
describe("INT02 mapping (synthetic fixtures)", () => {
  it("conserves common identity across scenarios despite amount/key changes", () => {
    const f = [raw(), raw({ Scenario: "Sales Funnels", "Base Amount Ex VAT": "200.00", Key: "OTHER" })];
    const before = JSON.stringify(f);
    const result = map([history()], f);
    expect(result.request.forecastEvents).toHaveLength(2);
    expect(new Set(result.request.forecastEvents.map((r) => r.eventId)).size).toBe(1);
    expect(result.request.forecastEvents.map((r) => r.baseAmountExVat).sort()).toEqual(["100.00", "200.00"]);
    expect(result.controls.accounted).toBe(3);
    expect(JSON.stringify(f)).toBe(before);
    expect(result.request.forecastEvents[0]).not.toHaveProperty("datePaid");
  });
  it("deduplicates period repetitions before counting historical invoices", () => {
    const r = map([
      history(),
      history({ Period: "2026-11" }),
      history({ "Invoice Line ID": "L2", Key: "K2" }),
    ]);
    expect(r.request.historicalInvoices).toHaveLength(1);
    expect(r.controls.collapsedHistoryRows).toBe(2);
    expect(r.request.historicalInvoices[0].invoiceLineId).toBeNull();
  });
  it("aggregates distinct forecast lines but not repeated periods", () => {
    const r = map(
      [],
      [
        raw(),
        raw({ Period: "2026-11" }),
        raw({ "Invoice Line ID": "L2", Key: "K2", "Base Amount Ex VAT": "20.20" }),
      ],
    );
    expect(r.request.forecastEvents[0].baseAmountExVat).toBe("120.20");
    expect(r.controls.collapsedForecastRows).toBe(2);
  });
  it("keeps missing money and currency null, never EUR/zero by default", () => {
    const r = map([], [raw({ Currency: null, "Base Amount Ex VAT": null })]);
    expect(r.request.forecastEvents[0]).toMatchObject({ currency: null, baseAmountExVat: null });
  });
  it("rejects a forecast source with a real Invoice transaction type", () => {
    const r = map([], [raw({ TransType: "Invoice" })]);
    expect(r.request.forecastEvents).toHaveLength(0);
    expect(r.excluded[0].code).toBe("FORECAST_NOT_FORECAST");
  });
  for (const [name, patch, code] of [
    ["unknown status", { "Payment status": null }, "STATUS_UNKNOWN"],
    ["boolean status", { "Payment status": false }, "STATUS_UNKNOWN"],
    ["missing identity", { Project: null }, "FORECAST_IDENTITY_INCOMPLETE"],
    ["unknown customer", { "End customer": "UNKNOWN" }, "CLIENT_UNRESOLVED"],
    ["bad date", { "Invoice date": "2026-02-30" }, "DATE_INVALID"],
    ["overprecision", { "Base Amount Ex VAT": "100.001" }, "AMOUNT_PRECISION_REVIEW"],
    ["paid forecast", { "Date paid": "2026-11-01" }, "FORECAST_HAS_REAL_PAID_DATE"],
  ] as const) {
    it(`reviews ${name} without silently dropping it`, () => {
      const r = map([], [raw(patch)]);
      expect(r.request.forecastEvents).toHaveLength(0);
      expect(r.reviews[0].code).toBe(code);
      expect(r.controls.reviewedRows).toBe(1);
    });
  }
  it("excludes other sources, already paid and overdue forecast", () => {
    const r = map(
      [],
      [raw({ Source: "Accrual" }), raw({ "Payment status": "Paid" }), raw({ "Invoice date": "2026-09-30" })],
    );
    expect(r.controls.excludedRows).toBe(3);
    expect(r.request.forecastEvents).toHaveLength(0);
  });
  it("quarantines an entire invoice if one of its lines conflicts", () => {
    const r = map([history(), history({ "Invoice Line ID": "L2", "Date paid": "2026-09-01" })]);
    expect(r.request.historicalInvoices).toHaveLength(0);
    expect(r.controls.reviewedRows).toBe(2);
  });
  it("does not learn an incomplete invoice if one line has invalid paid date", () => {
    const r = map([history(), history({ "Invoice Line ID": "L2", "Date paid": null })]);
    expect(r.request.historicalInvoices).toHaveLength(0);
    expect(r.controls.reviewedRows).toBe(2);
  });
  it("quarantines a forecast event with an invalid monetary sibling", () => {
    const r = map([], [raw(), raw({ "Invoice Line ID": "L2", "Base Amount Ex VAT": "invalid" })]);
    expect(r.request.forecastEvents).toHaveLength(0);
    expect(r.controls.reviewedRows).toBe(2);
  });
  it("reviews cross-source invoice collisions instead of doubling the sample", () => {
    const r = map([history(), history({ Source: "Pennylane" })]);
    expect(r.request.historicalInvoices).toHaveLength(0);
    expect(r.controls.reviewedRows).toBe(2);
  });
  it("never reconstructs an unpaid label from a future payment", () => {
    const r = map([history({ "Date paid": "2026-10-15" })]);
    expect(r.request.historicalInvoices).toHaveLength(0);
    expect(r.reviews[0].code).toBe("HISTORY_PAYMENT_NOT_QUALIFIED_ASOF");
  });
  it("blocks the sibling scenario too when an event has an unknown status", () => {
    const r = map([], [raw(), raw({ Scenario: "Sales Funnels", "Payment status": null })]);
    expect(r.request.forecastEvents).toHaveLength(0);
    expect(r.controls.reviewedRows).toBe(2);
  });
  it("does not use credit notes or payments as historical invoices", () => {
    const r = map([history({ TransType: "Credit note" }), history({ TransType: "Payment" })]);
    expect(r.request.historicalInvoices).toHaveLength(0);
    expect(r.controls.excludedRows).toBe(2);
  });
  it("keeps repeated period source keys as provenance, not distinct payments", () => {
    const r = map([], [raw(), raw({ Period: "2026-11", Key: "OTHER-PERIOD-KEY" })]);
    expect(r.request.forecastEvents[0].baseAmountExVat).toBe("100.00");
    expect(r.request.forecastEvents[0].sourceKey).toBeNull();
    expect(r.controls.collapsedForecastRows).toBe(1);
  });
  it("supports empty populations and does not infer a model", () => {
    expect(map().request.forecastEvents).toEqual([]);
    expect(map().controls.predictionsGenerated).toBe(false);
  });
  it("produces order-independent content hashes", () => {
    expect(rowsHash([raw(), raw({ Key: "K2" })])).toBe(rowsHash([raw({ Key: "K2" }), raw()]));
  });
});

describe("T03 — grain facture et source PostgreSQL", () => {
  it("normalise les clients sans annuaire", async () => {
    const { normalizePredictionClient } = await import("./source-mapper");
    expect(normalizePredictionClient("  Acme   SAS ")).toBe("acme sas");
    expect(normalizePredictionClient(" ÉTÉ & Co ")).toBe("ete co");
  });
  it("compte une facture historique une seule fois malgré plusieurs lignes", async () => {
    const { dedupeDatabaseHistory } = await import("./source-mapper");
    const rows = [
      {
        Source: "Legacy",
        "Invoice ID": "I1",
        "End customer": "Acme",
        "Invoice date": "2026-01-01",
        "Date paid": "2026-01-31",
        "Payment status": "Paid",
        "Revenue category": "Software",
      },
      {
        Source: "Legacy",
        "Invoice ID": "I1",
        "End customer": "Acme",
        "Invoice date": "2026-01-01",
        "Date paid": "2026-01-31",
        "Payment status": "Paid",
        "Revenue category": "Software",
      },
      {
        Source: "Pennylane",
        "Invoice ID": "P1",
        "End customer": "Beta",
        "Invoice date": "2026-01-02",
        "Date paid": null,
        "Payment status": "Unpaid",
      },
    ];
    const out = dedupeDatabaseHistory(rows);
    expect(out.rows).toHaveLength(2);
    expect(out.collapsed).toBe(1);
    expect(out.rows.find((row) => row.invoiceId === "I1")?.lineCount).toBe(2);
    expect(out.rows.find((row) => row.invoiceId === "I1")?.revenueCategory).toBe("Software");
    expect(
      dedupeDatabaseHistory([
        {
          Source: "Legacy",
          "Invoice ID": "I2",
          "End customer": null,
          "Billable customer": "Do not use as client identity",
          "Invoice date": "2026-01-02",
        },
      ]).rows,
    ).toHaveLength(0);
  });
  it("partage l'événement entre scénarios et sépare les paires", async () => {
    const { dedupeDatabaseForecast } = await import("./source-mapper");
    const base = {
      Source: "Forecast",
      "End customer": "Acme",
      "Invoice date": "2026-11-01",
      "Short code": "SUACM",
      "Long code": "SUACM-FR-B2C",
      Project: "B2C",
      "Period start date": "2026-11-01",
      "Period end date": "2026-11-30",
      "Payment terms": "30 days",
      "Payment status": "Unpaid",
    };
    const out = dedupeDatabaseForecast([
      { ...base, Scenario: "BC" },
      { ...base, Scenario: "SF" },
      { ...base, Scenario: "BC" },
    ]);
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0].eventId).toBe(out.rows[1].eventId);
    expect(out.collapsed).toBe(1);
    expect(dedupeDatabaseForecast([{ ...base, Scenario: "WC", "Payment status": null }]).rows).toEqual([]);
    // Le nom saisi est conservé pour l'affichage ; l'identité reste normalisée.
    expect(out.rows[0]).toMatchObject({ clientId: "acme", clientLabel: "Acme" });
  });
  it("contrôle les sources historiques, scénarios et doublons", async () => {
    const { databaseSourceCoverage } = await import("./source-mapper");
    const out = databaseSourceCoverage(
      [
        {
          Source: "Legacy",
          "Invoice ID": "I1",
          "End customer": "A",
          "Invoice date": "2026-01-01",
          "Payment status": "Paid",
          "Date paid": "2026-01-10",
        },
      ],
      [
        {
          Source: "Forecast",
          Scenario: "BC",
          "End customer": "A",
          "Invoice date": "2026-11-01",
          "Payment status": "Unpaid",
        },
      ],
    );
    expect(out).toMatchObject({
      historyInvoices: 1,
      forecastEvents: 1,
      historySources: ["Legacy"],
      scenarios: ["BC"],
    });
  });
});
