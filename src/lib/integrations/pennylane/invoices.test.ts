import { describe, expect, it } from "vitest";
import { decimalText, toCustomerValues, toInvoiceValues, toLineValues, updatedSinceFilter } from "./invoices";

describe("factures Pennylane → tables Neon", () => {
  it("convertit une facture (montants en devise, HT déduit, références)", () => {
    const values = toInvoiceValues({
      id: 42,
      invoice_number: "F-2026-001",
      status: "upcoming",
      customer: { id: 7, url: "https://example.test" },
      currency: "EUR",
      date: "2026-10-01",
      deadline: "2026-10-31T00:00:00Z",
      currency_amount: "120.00",
      currency_tax: "20",
      remaining_amount_with_tax: 120,
      credit_note: false,
      updated_at: "2026-10-02T10:00:00Z",
    });
    expect(values).toMatchObject({
      invoiceId: "42",
      invoiceNumber: "F-2026-001",
      customerId: "7",
      invoiceDate: "2026-10-01",
      dueDate: "2026-10-31",
      amountInclVat: "120.00",
      amountVat: "20.00",
      amountExVat: "100.00",
      remainingInclVat: "120.00",
      creditNote: false,
      pennylaneUpdatedAt: "2026-10-02T10:00:00Z",
    });
  });

  it("refuse une facture sans identifiant, garde null pour un champ illisible", () => {
    expect(toInvoiceValues({ invoice_number: "X" })).toBeNull();
    expect(toInvoiceValues({ id: 1, currency_amount: "abc", date: "31/10/2026" })).toMatchObject({
      amountInclVat: null,
      invoiceDate: null,
    });
  });

  it("convertit une ligne et sa période", () => {
    expect(
      toLineValues(
        {
          id: 9,
          label: "Licence",
          currency_amount: "60",
          currency_tax: "10",
          vat_rate: "FR_200",
          quantity: 1,
          imputation_dates: { start_date: "2026-10-01", end_date: "2026-12-31" },
        },
        0,
      ),
    ).toMatchObject({
      lineId: "9",
      amountExVat: "50.00",
      periodStart: "2026-10-01",
      periodEnd: "2026-12-31",
    });
  });

  it("nomme un client (société ou personne)", () => {
    expect(toCustomerValues("1", { name: "ACME" }).name).toBe("ACME");
    expect(toCustomerValues("2", { first_name: "Ada", last_name: "L" }).name).toBe("Ada L");
    expect(toCustomerValues("3", {}).name).toBeNull();
  });

  it("arrondit demi loin de zéro et filtre sur updated_at", () => {
    expect(decimalText("-2.005")).toBe("-2.01");
    expect(updatedSinceFilter(null)).toBeUndefined();
    expect(JSON.parse(updatedSinceFilter("2026-10-01T00:00:00Z") as string)).toEqual([
      { field: "updated_at", operator: "gteq", value: "2026-10-01T00:00:00Z" },
    ]);
  });
});
