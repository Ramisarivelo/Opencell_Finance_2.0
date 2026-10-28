import { describe, expect, it } from "vitest";
import { parseUploadedSources } from "./upload-source";

const headers = [
  "Invoice ID",
  "Invoice Line ID",
  "Key",
  "End customer",
  "Billable customer",
  "Invoice date",
  "Date paid",
  "Due date",
  "Payment status",
  "Payment terms",
  "Period start date",
  "Period end date",
  "Project",
  "Long code",
  "Short code",
  "Revenue category",
  "Revenue sub-category",
  "Scenario",
  "Source",
  "TransType",
  "Period",
  "Currency",
  "Base Amount Ex VAT",
  "Date payment expected",
];
const row = [
  "I1",
  "L1",
  "K1",
  "Client",
  "Client",
  "2026-01-01",
  "",
  "2026-02-01",
  "Unpaid",
  "30",
  "2026-01-01",
  "2026-01-31",
  "P",
  "SUCLI-FR-X",
  "CLI",
  "License",
  "SaaS",
  "Board Forecast",
  "Forecast",
  "Forecast",
  "2026-01",
  "EUR",
  "100.00",
  "",
];
describe("uploaded source", () => {
  it("parses CSV and separates Forecast", async () => {
    const r = await parseUploadedSources(Buffer.from(`${headers.join(",")}\n${row.join(",")}`), "source.csv");
    expect(r.forecast.receivedRows).toBe(1);
    expect(r.history.receivedRows).toBe(0);
  });
  it("rejects missing columns", async () => {
    await expect(parseUploadedSources(Buffer.from("Source\nForecast"), "source.csv")).rejects.toThrow(
      "UPLOAD_COLUMNS_MISSING",
    );
  });
});
