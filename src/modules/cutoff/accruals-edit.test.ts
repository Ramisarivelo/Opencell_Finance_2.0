import { describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { accrualInsertRows, activeFaeAccruals, activeFaeValidation, replaceFaeAccruals } from "./accruals";
import { accrualLinesInput } from "./fae/accrual-input";

const line = (overrides: Record<string, unknown> = {}) => ({
  key: "L1",
  endCustomer: "Acme",
  billableCustomer: "Acme SAS",
  shortCode: "ACM",
  longCode: "LIC-001",
  project: "Plateforme",
  revenueCategory: "Licensing",
  revenueSubCategory: "Advanced Support",
  label: "Maintenance T4",
  periodStartDate: "2026-10-01",
  periodEndDate: "2026-12-31",
  vatRate: "0.2",
  baseAmountExVat: "1000.00",
  amountVat: "200.00",
  account: "70600000",
  delayDays: 45,
  invoiceDate: "2026-11-30",
  datePaymentExpected: "2027-01-14",
  ...overrides,
});

describe("accruals modifiables avant écriture", () => {
  it("recalcule le TTC côté serveur et rejette les montants ou références invalides", () => {
    const [parsed] = accrualLinesInput.parse([line({ amountIncVat: "999.00" })]);
    expect(parsed.amountIncVat).toBe("1200.00");
    expect(() => accrualLinesInput.parse([line({ baseAmountExVat: "12,5" })])).toThrow();
    expect(() => accrualLinesInput.parse([line(), line()])).toThrow();
    expect(() => accrualLinesInput.parse([])).toThrow();
    expect(() => accrualLinesInput.parse([line({ invoiceDate: "2026-02-31" })])).toThrow();
  });

  it("enregistre des lignes modifiées et les recharge comme génération active", async () => {
    const db = await createTestDb();
    const first = accrualLinesInput.parse([
      line(),
      line({ key: "manuel-1", endCustomer: "Delta", baseAmountExVat: "50.00", amountVat: "10.00" }),
    ]);
    await replaceFaeAccruals(db, {
      month: "2026-10",
      validatedBy: "a@b.c",
      draftRevision: 0,
      rows: accrualInsertRows("2026-10", first),
    });
    const loaded = await activeFaeAccruals(db, "2026-10");
    expect(loaded.map((l) => [l.key, l.endCustomer, l.amountIncVat])).toEqual([
      ["L1", "Acme", "1200.00"],
      ["manuel-1", "Delta", "60.00"],
    ]);
    expect(loaded[0].datePaymentExpected).toBe("2027-01-14");
    expect(loaded[0].vatRate).toBe("0.2");

    // Modification d'un montant, retrait d'une ligne : la nouvelle génération remplace l'ancienne.
    const edited = accrualLinesInput.parse([
      { ...loaded[0], baseAmountExVat: "1500.00", amountVat: "300.00" },
    ]);
    const result = await replaceFaeAccruals(db, {
      month: "2026-10",
      validatedBy: "a@b.c",
      draftRevision: 0,
      rows: accrualInsertRows("2026-10", edited),
    });
    expect(result.superseded).toBe(2);
    const active = await activeFaeValidation(db, "2026-10");
    expect(active?.rows).toBe(1);
    expect(active?.totalTtc).toBe("1800.00");
  });
});
