import { describe, expect, it } from "vitest";
import { summarizeSource } from "./source-summary";
import { raw } from "./source-test-fixtures";

describe("INT02 raw controls", () => {
  it("separates scenarios and currencies and labels raw-period totals", () => {
    const r = summarizeSource([
      raw(),
      raw({ Scenario: "Sales Funnels", Currency: "USD", "Base Amount Ex VAT": "20.00" }),
    ]);
    expect(r.granularity).toBe("RAW_PERIOD_ROWS_NOT_CASH");
    expect(r.groups).toHaveLength(2);
    expect(r.groups.map((g) => g.rawAmountExVat).sort()).toEqual(["100.00", "20.00"]);
  });
  it("distinguishes invalid and absent amounts without inventing a monetary row", () => {
    const r = summarizeSource([raw({ "Base Amount Ex VAT": null }), raw({ "Base Amount Ex VAT": "bad" })]);
    expect(r.groups[0]).toMatchObject({ missingAmounts: 1, invalidAmounts: 1, rows: 2 });
    expect(r.missing["Date paid"]).toBe(2);
  });
  it("returns null ranges for an empty scope", () => {
    expect(summarizeSource([]).datePaid).toEqual({ min: null, max: null });
  });
});
