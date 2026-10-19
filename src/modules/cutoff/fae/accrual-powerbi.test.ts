import { describe, expect, it } from "vitest";
import type { PowerBiAccrual } from "../accruals";
import { defaultInvoiceDate, resolveAccrualDates } from "./accrual-dates";
import { accrualGenerationInput } from "./accrual-input";
import { buildAccrualsWorkbook } from "./powerbi-export";

const ACCRUAL: PowerBiAccrual = {
  key: "Pennylane 2026-09-30 / ligne 7",
  endCustomer: "Babilou",
  billableCustomer: "Cognizant",
  shortCode: "SUBAB",
  longCode: "SUBAB-FR-B2B",
  project: "XXX",
  revenueCategory: "License",
  revenueSubCategory: "Support avancé",
  label: "COGNIZ Support avancé",
  periodStartDate: "2026-07-01",
  periodEndDate: "2026-07-31",
  vatRate: "0.2",
  baseAmountExVat: "2315.00",
  amountVat: "463.00",
  amountIncVat: "2778.00",
  account: "706",
  delayDays: 60,
  invoiceDate: "2026-10-31",
  datePaymentExpected: "2026-12-30",
  flags: [],
};

describe("dates des accruals Power BI", () => {
  it("facture par défaut à la fin du mois qui suit la clôture", () => {
    expect(defaultInvoiceDate("2026-09")).toBe("2026-10-31");
    expect(defaultInvoiceDate("2026-12")).toBe("2027-01-31");
    expect(defaultInvoiceDate("2026-01")).toBe("2026-02-28");
  });

  it("paiement prévu = facturation + délai, sauf saisie (vide comprise)", () => {
    expect(resolveAccrualDates({ delayDays: 60, fallbackInvoiceDate: "2026-10-31" })).toEqual({
      invoiceDate: "2026-10-31",
      datePaymentExpected: "2026-12-30",
    });
    expect(
      resolveAccrualDates({
        delayDays: 60,
        fallbackInvoiceDate: "2026-10-31",
        override: { invoiceDate: "2026-10-15" },
      }),
    ).toEqual({ invoiceDate: "2026-10-15", datePaymentExpected: "2026-12-14" });
    expect(
      resolveAccrualDates({
        delayDays: 60,
        fallbackInvoiceDate: "2026-10-31",
        override: { datePaymentExpected: null },
      }).datePaymentExpected,
    ).toBeNull();
    expect(
      resolveAccrualDates({ delayDays: null, fallbackInvoiceDate: "2026-10-31" }).datePaymentExpected,
    ).toBe(null);
  });

  it("n'accepte que des dates ISO valides en entrée de génération", () => {
    const ok = accrualGenerationInput.safeParse({
      invoiceDate: "2026-10-31",
      overrides: {
        "Pennylane 2026-09-30 / ligne 7": { invoiceDate: "2026-10-15", datePaymentExpected: null },
      },
    });
    expect(ok.success).toBe(true);
    for (const invoiceDate of ["2026-13-01", "2026-02-30", "31/10/2026", ""]) {
      expect(accrualGenerationInput.safeParse({ invoiceDate, overrides: {} }).success).toBe(false);
    }
  });
});

describe("export Excel des accruals", () => {
  it("reprend les deux feuilles du gabarit Accruals.xlsx", async () => {
    const workbook = await buildAccrualsWorkbook({ month: "2026-09", accruals: [ACCRUAL] });
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      "Accruals - Pennylane",
      "Accruals - Powerbi",
    ]);

    const pennylane = workbook.getWorksheet("Accruals - Pennylane");
    expect(pennylane?.getRow(1).getCell(1).value).toBe("Code");
    expect(pennylane?.getRow(2).getCell(1).value).toBe("SUBAB-FR-B2B");
    expect(pennylane?.getRow(2).getCell(10).value).toBe(2315);
    expect(pennylane?.getRow(2).getCell(14).value).toEqual(new Date(Date.UTC(2026, 8, 30)));

    const powerbi = workbook.getWorksheet("Accruals - Powerbi");
    const header = (powerbi?.getRow(1).values as unknown[]).slice(1);
    expect(header).toHaveLength(29);
    const cell = (name: string) => powerbi?.getRow(2).getCell(header.indexOf(name) + 1).value;
    expect(cell("End customer")).toBe("Babilou");
    expect(cell("TransType")).toBe("Accrual");
    expect(cell("Source")).toBe("Pennylane");
    expect(cell("Invoice date")).toEqual(new Date(Date.UTC(2026, 9, 31)));
    expect(cell("Accrual date")).toEqual(new Date(Date.UTC(2026, 8, 30)));
    expect(cell("Date payment expected")).toEqual(new Date(Date.UTC(2026, 11, 30)));
    expect(cell("Payment status")).toBe("Unpaid");
    expect(cell("Amount Inc VAT")).toBe(2778);
    // Saisis à la main dans le gabarit : jamais inventés.
    expect(cell("Deal status")).toBeNull();
    expect(cell("Sales status")).toBeNull();
  });
});
