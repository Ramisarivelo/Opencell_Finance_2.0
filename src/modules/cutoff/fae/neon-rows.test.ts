import { describe, expect, it } from "vitest";
import type { PowerBiAccrual } from "../accruals";
import { hasForecastInvoiceDate, rowsFromAccruals } from "./neon-rows";

const accrual: PowerBiAccrual = {
  key: "Pennylane 2026-09-30 / ligne 42",
  endCustomer: "ACME",
  billableCustomer: "ACME SAS",
  shortCode: "ACM",
  longCode: "SU-ACM-01",
  project: null,
  revenueCategory: "License",
  revenueSubCategory: null,
  label: "Licence \\ 01/10/2026 - 31/12/2026 \\ ACME",
  periodStartDate: "2026-10-01",
  periodEndDate: "2026-12-31",
  vatRate: "0.2",
  baseAmountExVat: "1000.00",
  amountVat: "200.00",
  amountIncVat: "1200.00",
  account: null,
  delayDays: 45,
  invoiceDate: "2026-10-31",
  datePaymentExpected: "2026-12-15",
  flags: [],
};

describe("rowsFromAccruals", () => {
  it("restitue la grille FAE depuis un accrual enregistré", () => {
    const [row] = rowsFromAccruals([accrual]);
    expect(row).toMatchObject({
      Client: "ACME",
      "Montant HT": "1000.00",
      "Code analytique": "SU-ACM-01",
      "TVA %": "0.2",
      "N° compte": "706",
      "Date facturation anticipée": "2026-10-31",
      Source: accrual.key,
    });
  });

  it("détecte une date de facturation prévisionnelle renseignée", () => {
    expect(hasForecastInvoiceDate(rowsFromAccruals([accrual]))).toBe(true);
    expect(hasForecastInvoiceDate([{ "Date facturation anticipée": "  " }, {}])).toBe(false);
  });
});
