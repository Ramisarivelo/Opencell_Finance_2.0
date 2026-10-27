/** Synthetic test data only; never a source of business predictions. */
import type { RawRow } from "./source-extraction";
export const CLOSING = "2026-09-30";
export const CLIENTS = { "SYNTHETIC CLIENT": "SYNTHETIC-C1" };
export function raw(overrides: RawRow = {}): RawRow {
  return {
    "Invoice ID": "SYNTHETIC-F1",
    "Invoice Line ID": "SYNTHETIC-L1",
    Key: "SYNTHETIC-K1",
    "End customer": "SYNTHETIC CLIENT",
    "Billable customer": "SYNTHETIC BILLABLE",
    "Invoice date": "2026-10-15T00:00:00",
    "Date paid": null,
    "Due date": "2026-11-15",
    "Payment status": "Unpaid",
    "Payment terms": "30 days",
    "Period start date": "2026-10-01",
    "Period end date": "2026-10-31",
    Project: "SYNTHETIC-PROJECT",
    "Long code": "SUTST-FR-B2B",
    "Short code": "TST",
    "Revenue category": "License",
    "Revenue sub-category": "SaaS",
    Scenario: "Board Forecast",
    Source: "Forecast",
    TransType: "Forecast",
    Period: "2026-10",
    Currency: "EUR",
    "Base Amount Ex VAT": "100.00",
    "Date payment expected": null,
    ...overrides,
  };
}
