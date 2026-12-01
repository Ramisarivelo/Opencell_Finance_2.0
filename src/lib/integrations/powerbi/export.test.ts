import { describe, expect, it } from "vitest";
import { faeAccrual } from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import {
  DEFAULT_PAGE_SIZE,
  EXPORT_DATASETS,
  fetchExportPage,
  isValidExportToken,
  MAX_PAGE_SIZE,
  parsePageRequest,
} from "./export";

const TOKEN = "a".repeat(64);

describe("jeton de l'export Power BI", () => {
  it("n'accepte que le jeton porteur configuré", () => {
    expect(isValidExportToken(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isValidExportToken(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isValidExportToken(`Bearer ${"b".repeat(64)}`, TOKEN)).toBe(false);
    expect(isValidExportToken(TOKEN, TOKEN)).toBe(false);
    expect(isValidExportToken(null, TOKEN)).toBe(false);
    expect(isValidExportToken("Bearer ", TOKEN)).toBe(false);
  });

  it("refuse tout accès si le jeton est absent ou trop court", () => {
    expect(isValidExportToken("Bearer x", null)).toBe(false);
    expect(isValidExportToken("Bearer short", "short")).toBe(false);
    expect(isValidExportToken(`Bearer ${TOKEN}`, undefined)).toBe(false);
  });
});

describe("pagination de l'export", () => {
  const parse = (query: string) => parsePageRequest(new URLSearchParams(query));

  it("valeurs par défaut et bornes", () => {
    expect(parse("")).toEqual({ offset: 0, limit: DEFAULT_PAGE_SIZE });
    expect(parse("offset=4000&limit=100")).toEqual({ offset: 4000, limit: 100 });
    expect(parse(`limit=${MAX_PAGE_SIZE}`)).toEqual({ offset: 0, limit: MAX_PAGE_SIZE });
    for (const bad of [
      `limit=${MAX_PAGE_SIZE + 1}`,
      "limit=0",
      "limit=-1",
      "offset=-5",
      "offset=abc",
      "limit=1e3",
    ]) {
      expect(parse(bad)).toBeNull();
    }
  });

  it("n'expose que des vues autorisées, avec un tri déterministe", () => {
    expect(Object.keys(EXPORT_DATASETS)).toEqual([
      "billing_revenue_active",
      "overdue_payment_date",
      "overdue_correction",
      "fae_accrual",
      "end_customer",
      "billable_customer",
      "billing_line",
      "pennylane_invoice",
      "pennylane_invoice_line",
      "pennylane_customer",
      "pennylane_invoice_category",
      "customer_invoices",
      "pennylane_invoice_line_category",
    ]);
    for (const dataset of Object.values(EXPORT_DATASETS)) expect(dataset.orderBy.length).toBeGreaterThan(0);
  });
});

describe("page d'export", () => {
  async function seed(count: number) {
    const db = await createTestDb();
    const validationId = crypto.randomUUID();
    await db.insert(faeAccrual).values(
      Array.from({ length: count }, (_, i) => ({
        validationId,
        closingMonth: "2026-09",
        accrualDate: "2026-09-30",
        endCustomer: `Client ${i + 1}`,
        baseAmountExVat: "1234.50",
        amountVat: "246.90",
        amountIncVat: "1481.40",
        invoiceDate: "2026-10-31",
        datePaymentExpected: "2026-12-30",
        lineNo: i + 1,
        status: "active",
        validatedBy: "a@bios.fr",
        sourceDraftRevision: 0,
      })),
    );
    return db;
  }
  const dataset = { view: "fae_accrual", orderBy: ["closing_month", "line_no", "id"] } as const;

  it("renvoie des dates AAAA-MM-JJ sans décalage de fuseau et des montants numériques", async () => {
    const db = await seed(1);
    const { rows, next } = await fetchExportPage(db, dataset, { offset: 0, limit: 10 });
    expect(next).toBeNull();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      closing_month: "2026-09",
      accrual_date: "2026-09-30",
      invoice_date: "2026-10-31",
      date_payment_expected: "2026-12-30",
      base_amount_ex_vat: 1234.5,
      amount_inc_vat: 1481.4,
      payment_delay_days: null,
    });
    // L'ordre des colonnes est celui de la vue : Power BI crée les colonnes dans cet ordre.
    expect(Object.keys(rows[0]).slice(0, 3)).toEqual(["id", "validation_id", "closing_month"]);
  });

  it("pagine sans perdre ni répéter de ligne", async () => {
    const db = await seed(5);
    const seen: number[] = [];
    let offset: number | null = 0;
    let pages = 0;
    while (offset !== null) {
      const page = await fetchExportPage(db, dataset, { offset, limit: 2 });
      seen.push(...page.rows.map((row) => row.line_no as number));
      offset = page.next;
      pages += 1;
    }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(pages).toBe(3);
    // Page exactement pleine : pas de page suivante fantôme.
    expect((await fetchExportPage(db, dataset, { offset: 0, limit: 5 })).next).toBeNull();
    expect((await fetchExportPage(db, dataset, { offset: 5, limit: 5 })).rows).toEqual([]);
  });
});
