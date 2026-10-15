import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { faeAccrual } from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import { activeFaeValidation, buildAccrualRows, replaceFaeAccruals } from "./accruals";
import type { Row } from "./core/types";
import { buildVatReferential } from "./core/vat";
import { engines } from "./engines";

function fact(partial: Partial<FactRevenueLine>): FactRevenueLine {
  return {
    invoiceId: "I1",
    invoiceLineId: "L1",
    endCustomer: null,
    billableCustomer: null,
    shortCode: null,
    longCode: null,
    project: null,
    revenueCategory: null,
    revenueSubCategory: null,
    vatRate: "0.2",
    invoiceDate: "2026-01-15",
    accrualDate: null,
    periodStartDate: null,
    periodEndDate: null,
    dueDate: null,
    datePaid: null,
    paymentTerms: null,
    paymentStatus: null,
    baseAmountExVat: null,
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: null,
    source: null,
    period: null,
    ...partial,
  };
}

const FACTS: FactRevenueLine[] = [
  fact({
    invoiceId: "I1",
    endCustomer: "ACME SAS",
    billableCustomer: "ACME Holding",
    longCode: "SUTST-FR-T20",
    shortCode: "T20",
    project: "Projet Alpha",
    revenueCategory: "Licensing",
    revenueSubCategory: "Recurring",
  }),
  fact({ invoiceId: "I0", endCustomer: "Globex France", billableCustomer: "Globex Group", vatRate: "0.2" }),
];

const MONTH = "2026-09";
const CLOSING = "2026-09-30";

function faeRun(rows: Row[]) {
  const context = { month: MONTH, closingDate: CLOSING, vat: buildVatReferential(FACTS) };
  const computed = engines.FAE.compute(rows, context);
  const validation = engines.FAE.validate(computed, context);
  return { computed, validation };
}

const ROWS: Row[] = [
  {
    Client: "ACME SAS",
    "Libellé facture": "Licence Cloud",
    "Montant HT": "1000.00",
    "Code analytique": "SUTST-FR-T20",
    "N° compte": "706",
    "Date début": "2026-09-01",
    "Date fin": "2026-10-31",
    Source: "Pennylane 2026-08-31 / ligne 90011",
  },
  {
    Client: "Globex France",
    "Libellé facture": "Support",
    "Montant HT": "500.00",
    "Code analytique": "OCSUP-FR-A02",
    "N° compte": "706",
  },
  // Ligne invalide : exclue des accruals.
  { Client: "", "Libellé facture": "Brouillon", "Montant HT": "abc", "N° compte": "706" },
];

describe("accruals FAE pour Power BI", () => {
  it("n'écrit que les lignes retenues, enrichies depuis Fact_Revenue", () => {
    const { computed, validation } = faeRun(ROWS);
    expect(validation.statuses[2]).toBe("invalide");
    const rows = buildAccrualRows({
      month: MONTH,
      closingDate: CLOSING,
      computed,
      statuses: validation.statuses,
      facts: FACTS,
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      closingMonth: MONTH,
      accrualDate: CLOSING,
      endCustomer: "ACME SAS",
      billableCustomer: "ACME Holding",
      longCode: "SUTST-FR-T20",
      project: "Projet Alpha",
      revenueCategory: "Licensing",
      baseAmountExVat: "1000.00",
      amountVat: "200.00",
      amountIncVat: "1200.00",
      vatRate: "0.200000",
      periodStartDate: "2026-09-01",
      lineNo: 1,
      currency: "EUR",
    });
    // Sans Long code connu, retombe sur le End customer.
    expect(rows[1]).toMatchObject({ billableCustomer: "Globex Group", longCode: "OCSUP-FR-A02", lineNo: 2 });
  });

  it("remplace les accruals actifs d'un mois à la revalidation (anciens conservés en superseded)", async () => {
    const db = await createTestDb();
    const { computed, validation } = faeRun(ROWS);
    const rows = buildAccrualRows({
      month: MONTH,
      closingDate: CLOSING,
      computed,
      statuses: validation.statuses,
      facts: FACTS,
    });
    const other = buildAccrualRows({
      month: "2026-08",
      closingDate: "2026-08-31",
      computed,
      statuses: validation.statuses,
      facts: FACTS,
    });

    expect(await activeFaeValidation(db, MONTH)).toBeNull();
    const otherMonth = await replaceFaeAccruals(db, {
      month: "2026-08",
      validatedBy: "a@bios.fr",
      draftRevision: 1,
      rows: other,
    });
    const first = await replaceFaeAccruals(db, {
      month: MONTH,
      validatedBy: "a@bios.fr",
      draftRevision: 2,
      rows,
    });
    expect(first).toMatchObject({ inserted: 2, superseded: 0 });

    const second = await replaceFaeAccruals(db, {
      month: MONTH,
      validatedBy: "b@bios.fr",
      draftRevision: 5,
      rows: rows.slice(0, 1),
    });
    expect(second).toMatchObject({ inserted: 1, superseded: 2 });

    const all = await db.select().from(faeAccrual).where(eq(faeAccrual.closingMonth, MONTH));
    expect(all).toHaveLength(3);
    const active = all.filter((r) => r.status === "active");
    const old = all.filter((r) => r.status === "superseded");
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      validationId: second.validationId,
      validatedBy: "b@bios.fr",
      sourceDraftRevision: 5,
    });
    expect(old).toHaveLength(2);
    for (const row of old) {
      expect(row.validationId).toBe(first.validationId);
      expect(row.supersededByValidationId).toBe(second.validationId);
      expect(row.supersededAt).not.toBeNull();
    }

    // L'autre mois n'est pas touché.
    const untouched = await db
      .select()
      .from(faeAccrual)
      .where(and(eq(faeAccrual.closingMonth, "2026-08"), eq(faeAccrual.status, "active")));
    expect(untouched).toHaveLength(2);
    expect(untouched[0].validationId).toBe(otherMonth.validationId);

    const current = await activeFaeValidation(db, MONTH);
    expect(current).toMatchObject({
      validationId: second.validationId,
      validatedBy: "b@bios.fr",
      rows: 1,
      totalHt: "1000.00",
      totalTtc: "1200.00",
      draftRevision: 5,
    });
    expect(current?.validatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("deux validations simultanées laissent un seul jeu actif", async () => {
    const db = await createTestDb();
    const { computed, validation } = faeRun(ROWS);
    const rows = buildAccrualRows({
      month: MONTH,
      closingDate: CLOSING,
      computed,
      statuses: validation.statuses,
      facts: FACTS,
    });
    await Promise.all([
      replaceFaeAccruals(db, { month: MONTH, validatedBy: "a@bios.fr", draftRevision: 1, rows }),
      replaceFaeAccruals(db, { month: MONTH, validatedBy: "b@bios.fr", draftRevision: 2, rows }),
    ]);
    const active = await db
      .select()
      .from(faeAccrual)
      .where(and(eq(faeAccrual.closingMonth, MONTH), eq(faeAccrual.status, "active")));
    expect(new Set(active.map((r) => r.validationId)).size).toBe(1);
    expect(active).toHaveLength(2);
  });
});
