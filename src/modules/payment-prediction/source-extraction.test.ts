import { describe, expect, it, vi } from "vitest";
import { countQuery, dataQuery, extractPredictionSources, type RawRow, SCOPES } from "./source-extraction";
import { mapPredictionSources } from "./source-mapper";
import { raw } from "./source-test-fixtures";

function fake(input: RawRow[]) {
  const queries: string[] = [];
  const run = vi.fn(async (query: string): Promise<RawRow[]> => {
    queries.push(query);
    let selected = input.filter((r) =>
      query.includes('"legacy", "pennylane"')
        ? ["legacy", "pennylane"].includes(String(r.Source).trim().toLowerCase())
        : String(r.Source).trim().toLowerCase() === "forecast",
    );
    for (const m of query.matchAll(
      /LEFT\(CONVERT\('Fact_Revenue'\[([^\]]+)\], STRING\), (\d+)\), ""\) = "((?:""|[^"])*)"/g,
    )) {
      selected = selected.filter(
        (r) => String(r[m[1]] ?? "").slice(0, Number(m[2])) === m[3].replaceAll('""', '"'),
      );
    }
    if (query.startsWith('EVALUATE ROW("n"')) return [{ n: selected.length }];
    if (query.startsWith("EVALUATE DISTINCT")) {
      const matches = [...query.matchAll(/LEFT\(CONVERT\('Fact_Revenue'\[([^\]]+)\], STRING\), (\d+)\)/g)];
      const m = matches.at(-1);
      if (!m) throw new Error("bad test query");
      return [...new Set(selected.map((r) => String(r[m[1]] ?? "").slice(0, Number(m[2]))))].map((p) => ({
        p,
      }));
    }
    return selected;
  });
  return { run, queries };
}
const batch = () => ["AA1", "AA2", "AB1", "AB2", "BA1", "BA2", "BB1", "BB2"].map((Key) => raw({ Key }));
describe("INT02 complete counted extraction (synthetic source)", () => {
  it("runs extraction -> mapping -> INT01 with a balanced ledger and no predictions", async () => {
    const api = fake([
      raw({
        Source: "Legacy",
        TransType: "Invoice",
        "Invoice date": "2026-08-01",
        "Date paid": "2026-08-31",
        "Payment status": "Paid",
      }),
      raw(),
      raw({ Scenario: "Sales Funnels", "Base Amount Ex VAT": "200.00" }),
    ]);
    const extracted = await extractPredictionSources(api.run);
    const r = mapPredictionSources(
      extracted,
      {
        runId: "11111111-1111-4111-8111-111111111111",
        closingDate: "2026-09-30",
        extractedAt: "2026-09-30T12:00:00Z",
        modelVersion: "SYNTHETIC-TEST",
        rulesVersion: "SYNTHETIC-TEST",
        featureVersion: "SYNTHETIC-TEST",
      },
      { "SYNTHETIC CLIENT": "SYNTHETIC-C1" },
    );
    expect(r.controls).toMatchObject({
      received: 3,
      accounted: 3,
      historicalInvoices: 1,
      forecastScenarioRows: 2,
      forecastEvents: 1,
      predictionsGenerated: false,
      publicationAuthorized: false,
    });
    expect(r.request.forecastEvents[0]).not.toHaveProperty("predictedDatePaymentExpected");
  });
  it("extracts real and forecast separately, without filtering paid/review rows prematurely", async () => {
    const api = fake([
      raw(),
      raw({ Source: "Legacy" }),
      raw({ Source: "Pennylane" }),
      raw({ Source: "Accrual" }),
      raw({ "Payment status": null }),
    ]);
    const r = await extractPredictionSources(api.run);
    expect(r.history.receivedRows).toBe(2);
    expect(r.forecast.receivedRows).toBe(2);
    expect(r.forecast.rows.some((r) => r["Payment status"] === null)).toBe(true);
    expect(r.history.rows.concat(r.forecast.rows).some((r) => r.Source === "Accrual")).toBe(false);
  });
  it("subdivides proactively below API row ceilings and preserves every row", async () => {
    const api = fake(batch());
    const r = await extractPredictionSources(api.run, { rows: 4 });
    expect(r.forecast.receivedRows).toBe(8);
    expect(r.forecast.partitions).toBe(4);
    expect(new Set(r.forecast.rows.map((r) => r.Key)).size).toBe(8);
  });
  it("honors value limits independently from rows", async () => {
    const r = await extractPredictionSources(fake(batch()).run, { values: 100 });
    expect(r.forecast.receivedRows).toBe(8);
    expect(r.forecast.partitions).toBeGreaterThan(1);
  });
  it("subdivides when serialized content reaches its byte budget", async () => {
    const r = await extractPredictionSources(fake(batch()).run, { bytes: 5000 });
    expect(r.forecast.receivedRows).toBe(8);
    expect(r.forecast.partitions).toBeGreaterThan(1);
  });
  it("detects silent truncation via independent counts and retries disjoint partitions", async () => {
    const api = fake(batch());
    let once = true;
    const r = await extractPredictionSources(async (q) => {
      const rows = await api.run(q);
      if (q.startsWith("EVALUATE SELECTCOLUMNS") && once) {
        once = false;
        return rows.slice(0, 3);
      }
      return rows;
    });
    expect(r.forecast.receivedRows).toBe(8);
    expect(r.forecast.partitions).toBeGreaterThan(1);
  });
  it("fails on an unsplittable oversized scope rather than dropping duplicates", async () => {
    await expect(
      extractPredictionSources(fake([raw(), raw(), raw(), raw()]).run, { rows: 4 }),
    ).rejects.toThrow("UNSPLITTABLE_SCOPE");
  });
  it("does not disguise authorization errors as pagination", async () => {
    const api = fake([raw()]);
    await expect(
      extractPredictionSources(async (q) => {
        if (q.startsWith("EVALUATE SELECTCOLUMNS")) throw new Error("HTTP401");
        return api.run(q);
      }),
    ).rejects.toThrow("HTTP401");
  });
  it("refuses a missing partition list", async () => {
    const api = fake(batch());
    await expect(
      extractPredictionSources(async (q) => (q.startsWith("EVALUATE DISTINCT") ? [] : api.run(q)), {
        rows: 4,
      }),
    ).rejects.toThrow("INVALID_PARTITION");
  });
  it("refuses a changing source", async () => {
    const api = fake([raw()]);
    let counts = 0;
    await expect(
      extractPredictionSources(async (q) => {
        if (q === countQuery(SCOPES.forecast) && ++counts > 1) return [{ n: 2 }];
        return api.run(q);
      }),
    ).rejects.toThrow("SOURCE_CHANGED");
  });
  it("does not create a fake data row for empty scopes", async () => {
    const api = fake([]);
    const r = await extractPredictionSources(api.run);
    expect(r.forecast.rows).toEqual([]);
    expect(r.history.rows).toEqual([]);
    expect(api.queries.every((q) => q.startsWith('EVALUATE ROW("n"'))).toBe(true);
  });
  it("fails explicitly when memory or request budgets are reached", async () => {
    await expect(extractPredictionSources(fake(batch()).run, { maxTotalRows: 2 })).rejects.toThrow(
      "ROW_BUDGET",
    );
    await expect(extractPredictionSources(fake(batch()).run, { maxRequests: 1 })).rejects.toThrow(
      "QUERY_BUDGET",
    );
  });
  it("includes every contract field and never projects a predicted date", () => {
    expect(dataQuery(SCOPES.forecast)).toContain('"Date paid"');
    expect(dataQuery(SCOPES.forecast)).toContain('"Payment status"');
    expect(dataQuery(SCOPES.forecast)).toContain('"Invoice Line ID"');
    expect(dataQuery(SCOPES.forecast)).not.toContain("Predicted payment date");
  });
  it("rejects unsafe API budget settings", async () => {
    await expect(extractPredictionSources(fake([]).run, { rows: 100_000 })).rejects.toThrow("INVALID_LIMITS");
  });
});
