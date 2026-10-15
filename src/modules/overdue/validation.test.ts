import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { overdueDateChange, overdueInvoice, overduePaymentDate } from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import { loadOverdueView } from "./queries";
import {
  loadInvoiceHistory,
  suggestedDate,
  ValidationConflict,
  type ValidationItem,
  validatePaymentDates,
} from "./validation";

const COMPANY = "990001";
const TODAY = "2026-10-15";
let db: Db;

const item = (over: Partial<ValidationItem> & { invoiceId: string }): ValidationItem => ({
  expectedDate: "2026-10-30",
  expectedRevision: 0,
  origin: "manual",
  ruleDays: null,
  ...over,
});

beforeEach(async () => {
  db = await createTestDb();
  await db.insert(overdueInvoice).values([
    {
      companyId: COMPANY,
      invoiceId: "1",
      invoiceNumber: "F-1",
      customerId: "101",
      customer: "Orange Business",
      currency: "EUR",
      invoiceDate: "2026-07-01",
      dueDate: "2026-08-01",
      total: "120",
      remaining: "50",
      lines: [
        { lineId: "10", amountInclVat: "60", baseAmountExVat: "50" },
        { lineId: "11", amountInclVat: "60", baseAmountExVat: "50" },
      ],
    },
    {
      companyId: COMPANY,
      invoiceId: "2",
      invoiceNumber: "F-2",
      customerId: "102",
      customer: "SFR",
      currency: "EUR",
      invoiceDate: "2026-08-01",
      dueDate: "2026-09-01",
      total: "80",
      remaining: "80",
      lines: [],
    },
  ]);
});

describe("validation des dates attendues", () => {
  it("écrit la correction, le journal et la table Power BI par ligne de facture", async () => {
    const result = await validatePaymentDates(db, {
      companyId: COMPANY,
      actor: "marie@opencell.example",
      items: [item({ invoiceId: "1", origin: "rule", ruleDays: 60, expectedDate: "2026-09-30" })],
      now: new Date("2026-10-15T09:00:00Z"),
    });
    expect(result).toMatchObject({ validated: 1, unchanged: 0, paymentRows: 2, revisions: { "1": 1 } });
    const bi = await db.select().from(overduePaymentDate).orderBy(overduePaymentDate.invoiceLineId);
    expect(bi).toHaveLength(2);
    expect(bi[0]).toMatchObject({
      invoiceId: "F-1",
      pennylaneInvoiceId: "1",
      invoiceLineId: "10",
      customer: "Orange Business",
      amountInclVat: "60.00",
      baseAmountExVat: "50.00",
      invoiceRemaining: "50.00",
      expectedPaymentDate: "2026-09-30",
      revision: 1,
      validatedBy: "marie@opencell.example",
      status: "validated",
    });
    const journal = await db.select().from(overdueDateChange);
    expect(journal[0]).toMatchObject({
      actor: "marie@opencell.example",
      origin: "rule",
      ruleDays: 60,
      previousDate: suggestedDate("2026-08-01"),
      newDate: "2026-09-30",
      revision: 1,
    });
  });

  it("une facture sans ligne est écrite avec invoice_line_id vide", async () => {
    await validatePaymentDates(db, { companyId: COMPANY, actor: "a@b.c", items: [item({ invoiceId: "2" })] });
    const rows = await db.select().from(overduePaymentDate);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ invoiceLineId: "", amountInclVat: "80.00" });
  });

  it("la facture devient Traitée et reste modifiable : revalidation = révision + 1, BI mise à jour", async () => {
    await validatePaymentDates(db, { companyId: COMPANY, actor: "a@b.c", items: [item({ invoiceId: "1" })] });
    expect((await loadOverdueView(db, COMPANY, TODAY)).rows.find((r) => r.invoiceId === "1")?.treatment).toBe(
      "Traité",
    );
    const second = await validatePaymentDates(db, {
      companyId: COMPANY,
      actor: "paul@opencell.example",
      items: [item({ invoiceId: "1", expectedRevision: 1, expectedDate: "2026-11-20" })],
    });
    expect(second).toMatchObject({ validated: 1, revisions: { "1": 2 } });
    const bi = await db.select().from(overduePaymentDate);
    expect(bi).toHaveLength(2); // remplacées, pas dupliquées
    expect(bi.every((r) => r.expectedPaymentDate === "2026-11-20" && r.revision === 2)).toBe(true);
    expect(bi[0].validatedBy).toBe("paul@opencell.example");
    const history = await loadInvoiceHistory(db, COMPANY, "1");
    expect(history.map((h) => [h.revision, h.previousDate, h.newDate, h.actor])).toEqual([
      [2, "2026-10-30", "2026-11-20", "paul@opencell.example"],
      [1, suggestedDate("2026-08-01"), "2026-10-30", "a@b.c"],
    ]);
  });

  it("revalider la même date n'écrit rien", async () => {
    await validatePaymentDates(db, { companyId: COMPANY, actor: "a@b.c", items: [item({ invoiceId: "1" })] });
    const again = await validatePaymentDates(db, {
      companyId: COMPANY,
      actor: "a@b.c",
      items: [item({ invoiceId: "1", expectedRevision: 1 })],
    });
    expect(again).toMatchObject({ validated: 0, unchanged: 1, paymentRows: 0, revisions: { "1": 1 } });
    expect(await db.select().from(overdueDateChange)).toHaveLength(1);
  });

  it("verrou optimiste : une révision périmée annule tout le lot", async () => {
    await validatePaymentDates(db, { companyId: COMPANY, actor: "a@b.c", items: [item({ invoiceId: "1" })] });
    await expect(
      validatePaymentDates(db, {
        companyId: COMPANY,
        actor: "b@b.c",
        items: [
          item({ invoiceId: "2" }),
          item({ invoiceId: "1", expectedRevision: 0, expectedDate: "2026-12-01" }),
        ],
      }),
    ).rejects.toBeInstanceOf(ValidationConflict);
    expect(await db.select().from(overduePaymentDate)).toHaveLength(2); // seule la 1re validation
    expect((await loadOverdueView(db, COMPANY, TODAY)).rows.find((r) => r.invoiceId === "2")?.treatment).toBe(
      "À traiter",
    );
  });

  it("refuse une date antérieure à la facture et une facture qui n'est plus en retard", async () => {
    await expect(
      validatePaymentDates(db, {
        companyId: COMPANY,
        actor: "a@b.c",
        items: [item({ invoiceId: "1", expectedDate: "2026-06-30" })],
      }),
    ).rejects.toThrow(/antérieure/);
    await expect(
      validatePaymentDates(db, { companyId: COMPANY, actor: "a@b.c", items: [item({ invoiceId: "99" })] }),
    ).rejects.toBeInstanceOf(ValidationConflict);
  });
});
