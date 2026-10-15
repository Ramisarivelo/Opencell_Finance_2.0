import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { createTestDb } from "@/lib/db/testing";
import { loadFactRevenue, storeFactRevenueSnapshot } from "./fact-revenue";

function line(overrides: Partial<FactRevenueLine>): FactRevenueLine {
  return {
    invoiceId: "F1",
    invoiceLineId: "1",
    endCustomer: "ACME",
    billableCustomer: "ACME SAS",
    shortCode: "AC",
    longCode: "SU-ACME-01",
    project: "Licence",
    revenueCategory: "Licensing",
    revenueSubCategory: "Subscription",
    vatRate: "0.2",
    invoiceDate: "2026-01-31",
    accrualDate: null,
    periodStartDate: "2026-01-01",
    periodEndDate: "2026-01-31",
    dueDate: "2026-03-02",
    datePaid: null,
    paymentTerms: "30 days",
    paymentStatus: "Unpaid",
    baseAmountExVat: "1000.00",
    amountVat: "200.00",
    amountIncVat: "1200.00",
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: "Base case",
    source: "Pennylane",
    period: null,
    ...overrides,
  };
}

describe("instantané Fact_Revenue", () => {
  it("remplace l'extraction précédente et relit les montants exacts", async () => {
    const db = await createTestDb();
    await storeFactRevenueSnapshot(db, { datasetId: "ds", lines: [line({})], actor: "a@b.c" });
    await storeFactRevenueSnapshot(db, {
      datasetId: "ds",
      lines: [line({ invoiceDate: "2026-02-28" }), line({ invoiceLineId: "2", baseAmountExVat: "0.10" })],
      actor: "a@b.c",
    });
    const data = await loadFactRevenue(db);
    expect(data.snapshot?.rowCount).toBe(2);
    expect(data.snapshot?.latestInvoiceDate).toBe("2026-02-28");
    expect(data.lines.map((l) => l.baseAmountExVat).sort()).toEqual(["0.10", "1000.00"]);
    expect(data.lines[0].vatRate).toBe("0.200000");
  });
});
