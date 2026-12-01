import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { Db } from "@/lib/db";
import {
  pennylaneCustomer,
  pennylaneInvoice,
  pennylaneInvoiceCategory,
  pennylaneInvoiceLine,
  pennylaneInvoiceSync,
} from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import { PennylaneApiError } from "./client";
import { type InvoiceSyncReader, syncPennylaneInvoices } from "./invoice-sync";

type Raw = Record<string, unknown>;

/** Faux Pennylane en mémoire : liste paginée (2 par page), filtre `updated_at`, lignes, clients, suppressions. */
class FakeApi implements InvoiceSyncReader {
  invoices = new Map<string, Raw>();
  lines = new Map<string, Raw[]>();
  customers = new Map<string, Raw>();
  categories = new Map<string, Raw[]>();
  transactions = new Map<string, Raw[]>();
  deletions: string[] = [];
  calls: string[] = [];
  forbidden = new Set<string>();

  async getCurrentCompany() {
    return { id: "c1", name: "Opencell" };
  }

  async get<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push(path);
    const offset = Number(params.cursor ?? 0);
    const page = (items: Raw[]) => {
      const slice = items.slice(offset, offset + 2);
      const more = offset + 2 < items.length;
      return { items: slice, has_more: more, next_cursor: more ? String(offset + 2) : null } as T;
    };
    if (path === "/customer_invoices") {
      const since = params.filter ? (JSON.parse(String(params.filter))[0].value as string) : null;
      return page([...this.invoices.values()].filter((i) => !since || String(i.updated_at) >= since));
    }
    if (path === "/changelogs/customer_invoices") {
      return page(this.deletions.map((id) => ({ id, operation: "delete" })));
    }
    const lines = /^\/customer_invoices\/(\d+)\/invoice_lines$/.exec(path);
    if (lines) {
      if (!this.invoices.has(lines[1])) throw new PennylaneApiError("absente", { status: 404 });
      if (this.forbidden.has(lines[1])) throw new PennylaneApiError("interdite", { status: 403 });
      return page(this.lines.get(lines[1]) ?? []);
    }
    const sub = /^\/customer_invoices\/(\d+)\/(categories|payments)$/.exec(path);
    if (sub) {
      if (!this.invoices.has(sub[1])) throw new PennylaneApiError("absente", { status: 404 });
      const source = sub[2] === "categories" ? this.categories : this.transactions;
      return page(source.get(sub[1]) ?? []);
    }
    const customer = /^\/customers\/(\d+)$/.exec(path);
    if (customer) {
      const found = this.customers.get(customer[1]);
      if (!found) throw new PennylaneApiError("absent", { status: 404 });
      return found as T;
    }
    throw new Error(`Chemin inattendu ${path}`);
  }

  add(id: string, updatedAt: string, amount = "120.00") {
    this.invoices.set(id, {
      id: Number(id),
      invoice_number: `F-${id}`,
      customer: { id: 7 },
      currency: "EUR",
      date: "2026-10-01",
      deadline: "2026-10-31",
      currency_amount: amount,
      currency_tax: "20",
      updated_at: updatedAt,
    });
    this.lines.set(id, [
      { id: Number(`${id}01`), label: "Licence", currency_amount: amount, currency_tax: "20" },
    ]);
  }
}

let db: Db;
let api: FakeApi;
const far = () => Date.now() + 60_000;

beforeEach(async () => {
  db = await createTestDb();
  api = new FakeApi();
  api.customers.set("7", { name: "ACME" });
});

describe("synchronisation des factures Pennylane", () => {
  it("copie toutes les factures, leurs lignes et leurs clients", async () => {
    for (const id of ["1", "2", "3"]) api.add(id, "2026-10-01T00:00:00Z");
    const result = await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() });
    expect(result.complete).toBe(true);
    expect(result.mode).toBe("full");
    expect(await db.select().from(pennylaneInvoice)).toHaveLength(3);
    expect(await db.select().from(pennylaneInvoiceLine)).toHaveLength(3);
    const [customer] = await db.select().from(pennylaneCustomer);
    expect(customer.name).toBe("ACME");
    const [state] = await db.select().from(pennylaneInvoiceSync);
    expect(state.status).toBe("idle");
    expect(state.watermark).not.toBeNull();
  });

  it("en incrémental, ne relit que les factures modifiées et retire les supprimées", async () => {
    for (const id of ["1", "2", "3"]) api.add(id, "2020-01-01T00:00:00Z");
    await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() });
    api.calls = [];
    api.add("2", "2999-01-01T00:00:00Z", "240.00");
    api.invoices.delete("3");
    api.deletions.push("3");
    const result = await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() });
    expect(result.mode).toBe("incremental");
    const rows = await db.select().from(pennylaneInvoice);
    expect(rows.map((r) => r.invoiceId).sort()).toEqual(["1", "2"]);
    expect(rows.find((r) => r.invoiceId === "2")?.amountInclVat).toBe("240.00");
    // Seule la facture modifiée voit ses lignes relues ; le client déjà connu n'est pas relu.
    expect(api.calls.filter((c) => c.endsWith("/invoice_lines"))).toEqual([
      "/customer_invoices/2/invoice_lines",
    ]);
    expect(api.calls.some((c) => c.startsWith("/customers/"))).toBe(false);
    const lines = await db.select().from(pennylaneInvoiceLine).where(eq(pennylaneInvoiceLine.invoiceId, "2"));
    expect(lines[0].amountInclVat).toBe("240.00");
  });

  it("reprend au même curseur après un appel interrompu", async () => {
    for (const id of ["1", "2", "3", "4", "5"]) api.add(id, "2026-10-01T00:00:00Z");
    let result = await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: 0 });
    expect(result.complete).toBe(false);
    for (let i = 0; i < 30 && !result.complete; i++) {
      result = await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: 0 });
    }
    expect(result.complete).toBe(true);
    expect(await db.select().from(pennylaneInvoice)).toHaveLength(5);
    expect(await db.select().from(pennylaneInvoiceLine)).toHaveLength(5);
  });

  it("copie les catégories analytiques pondérées, la date de paiement et les conditions du client", async () => {
    api.add("1", "2026-10-01T00:00:00Z");
    api.add("2", "2026-10-01T00:00:00Z");
    Object.assign(api.invoices.get("1") ?? {}, {
      paid: true,
      status: "paid",
      pdf_invoice_subject: "Licence T4",
    });
    api.categories.set("1", [
      {
        id: 11,
        label: "SU-ACM-FR-001",
        weight: "0.75",
        category_group: { id: 809382 },
        analytical_code: null,
      },
      { id: 12, label: "PS-ACM-FR-002", weight: "0.25", category_group: { id: 809382 } },
      { id: 13, label: "New", weight: "1", category_group: { id: 1891778 } },
    ]);
    api.transactions.set("1", [
      { id: 1, date: "2026-11-02" },
      { id: 2, date: "2026-11-15" },
    ]);
    api.customers.set("7", {
      name: "ACME",
      payment_conditions: "45_days_end_of_month",
      billing_address: { city: "Paris", country_alpha2: "FR" },
    });
    await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() });
    const categories = await db
      .select()
      .from(pennylaneInvoiceCategory)
      .orderBy(pennylaneInvoiceCategory.categoryId);
    expect(categories.map((c) => [c.invoiceId, c.label, c.weight, c.categoryGroupId])).toEqual([
      ["1", "SU-ACM-FR-001", "0.750000", "809382"],
      ["1", "PS-ACM-FR-002", "0.250000", "809382"],
      ["1", "New", "1.000000", "1891778"],
    ]);
    const invoices = await db.select().from(pennylaneInvoice).orderBy(pennylaneInvoice.invoiceId);
    expect(invoices.map((i) => [i.paidDate, i.pdfInvoiceSubject])).toEqual([
      ["2026-11-15", "Licence T4"],
      [null, null],
    ]);
    // Facture non payée : les paiements ne sont pas lus.
    expect(api.calls).not.toContain("/customer_invoices/2/payments");
    const [customer] = await db.select().from(pennylaneCustomer);
    expect([customer.paymentConditions, customer.billingCity, customer.billingCountry]).toEqual([
      "45_days_end_of_month",
      "Paris",
      "FR",
    ]);
  });

  it("enregistre les lignes même si l'analytique est refusé, et le signale", async () => {
    api.add("1", "2026-10-01T00:00:00Z");
    const get = api.get.bind(api);
    api.get = async <T>(path: string, params?: Record<string, unknown>) => {
      if (path.endsWith("/categories")) throw new PennylaneApiError("interdit", { status: 403 });
      return get<T>(path, params);
    };
    const result = await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() });
    expect(result.complete).toBe(true);
    expect(result.stats?.failures?.[0]).toMatchObject({ kind: "categories", id: "1" });
    expect(await db.select().from(pennylaneInvoiceLine)).toHaveLength(1);
    const [invoice] = await db.select().from(pennylaneInvoice);
    // Relue à la prochaine synchronisation complète.
    expect(invoice.linesSyncedAt).toBeNull();
  });

  it("une resynchronisation complète retire les factures disparues", async () => {
    for (const id of ["1", "2"]) api.add(id, "2026-10-01T00:00:00Z");
    await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() });
    api.invoices.delete("2");
    await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far(), full: true });
    expect((await db.select().from(pennylaneInvoice)).map((r) => r.invoiceId)).toEqual(["1"]);
  });

  it("écarte une facture dont les lignes sont illisibles sans bloquer les autres", async () => {
    for (const id of ["1", "2", "3"]) api.add(id, "2026-10-01T00:00:00Z");
    api.lines.set("3", [
      { id: 301, currency_amount: "10", currency_tax: "0" },
      { id: 301, currency_amount: "12", currency_tax: "0" },
    ]);
    api.forbidden.add("2");
    const result = await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() });
    expect(result.complete).toBe(true);
    expect(result.stats?.failureCount).toBe(1);
    expect(result.stats?.failures?.[0]).toMatchObject({ kind: "lines", id: "2" });
    const lines = await db.select().from(pennylaneInvoiceLine);
    // Facture 3 : identifiant de ligne en double, la dernière occurrence gagne.
    expect(lines.filter((l) => l.invoiceId === "3").map((l) => l.amountInclVat)).toEqual(["12.00"]);
    const [failed] = await db.select().from(pennylaneInvoice).where(eq(pennylaneInvoice.invoiceId, "2"));
    expect(failed.linesStale).toBe(false);
    expect(failed.linesSyncedAt).toBeNull();
  });

  it("s'arrête sur une erreur générale (jeton refusé) et reprend au même point", async () => {
    api.add("1", "2026-10-01T00:00:00Z");
    const get = api.get.bind(api);
    let refuse = true;
    api.get = async <T>(path: string, params?: Record<string, unknown>) => {
      if (refuse && path.endsWith("/invoice_lines")) throw new PennylaneApiError("jeton", { status: 401 });
      return get<T>(path, params);
    };
    await expect(syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() })).rejects.toThrow(
      "jeton",
    );
    refuse = false;
    const result = await syncPennylaneInvoices(db, api, { companyId: "c1", deadline: far() });
    expect(result.complete).toBe(true);
    expect(await db.select().from(pennylaneInvoiceLine)).toHaveLength(1);
  });
});
