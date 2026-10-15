import { describe, expect, it } from "vitest";
import { diffDays } from "@/lib/core/dates";
import { sum } from "@/lib/core/money";
import { validateEdits } from "./edits";
import { advanceExtraction, extractOverdue, startExtraction, toSnapshot } from "./extraction";
import { expectedDate } from "./rules";
import { FakePennylane, snapshot, TODAY } from "./test-fixtures";

// Port de legacy/tests/test_overdue.py (hors interface Streamlit).

describe("règle de prévision", () => {
  it("échéance + délai, années bissextiles comprises", () => {
    expect(expectedDate("2026-08-01")).toBe("2026-09-30");
    expect(expectedDate("2026-10-20")).toBe("2026-12-19");
    expect(expectedDate("2024-01-30", 30)).toBe("2024-02-29");
    expect(expectedDate("2026-08-01", 0)).toBe("2026-08-01");
    expect(expectedDate("2026-08-01", 30)).toBe("2026-08-31");
    expect(expectedDate("2026-08-01", 90)).toBe("2026-10-30");
    expect(expectedDate("2026-08-01", 120)).toBe("2026-11-29");
  });
  it("refuse les délais invalides et une échéance non ISO", () => {
    for (const days of [-1, 1.5, true, "60", 10 ** 12]) {
      expect(() => expectedDate("2026-08-01", days)).toThrow();
    }
    expect(() => expectedDate("2026-08-01", 10 ** 9)).toThrow(/plage de dates/);
    expect(() => expectedDate(45600)).toThrow();
  });
});

describe("extraction Pennylane", () => {
  it("montants, identifiants et solde non dupliqué", async () => {
    const s = await snapshot();
    expect(s.rows).toHaveLength(2);
    expect(sum(s.rows.map((r) => r.baseAmountExVat)).toString()).toBe("100");
    expect(sum(s.balances.map((b) => b.remaining)).toString()).toBe("50");
    expect(s.rows.map((r) => r.lineId)).toEqual(["10", "11"]);
    expect(s.rows[0]).toMatchObject({
      invoiceNumber: "OPEN-1",
      amountInclVat: "60",
      baseAmountExVat: "50",
      customer: "Client",
      expectedDate: "2026-09-30",
      daysPastDue: 68,
      agingBucket: "61–90 jours",
      invoiceId: "1",
    });
  });

  it("filtre avant toute lecture de détail", async () => {
    for (const change of [
      { paid: true },
      { deadline: "2026-10-08" },
      { date: "2026-10-09" },
      { draft: true },
      { remaining_amount_with_tax: "0" },
      { currency_amount: "-120" },
    ]) {
      const c = new FakePennylane();
      Object.assign(c.invoices[0], change);
      expect((await extractOverdue(c, TODAY)).rows).toEqual([]);
      expect(c.calls).toEqual(["/customer_invoices"]);
    }
  });

  it("met en quarantaine une ligne au montant invalide", async () => {
    const c = new FakePennylane();
    c.lines[0].currency_tax = null;
    const s = await extractOverdue(c, TODAY);
    expect(s.rows).toEqual([]);
    expect(s.audit).toHaveLength(1);
    expect(s.audit[0].reason).toBe("Lignes incomplètes : ID, TTC ou TVA invalides");
  });

  it("signale un statut de paiement inconnu", async () => {
    const c = new FakePennylane();
    c.invoices[0].paid = null;
    expect((await extractOverdue(c, TODAY)).audit).toHaveLength(1);
  });

  it("refuse une grille dont la date diffère entre lignes ou dont la source change", async () => {
    const s = await snapshot();
    const mixed = s.rows.map((r, i) => (i === 0 ? { ...r, expectedDate: "2026-12-01" } : r));
    expect(() => validateEdits(s.rows, mixed)).toThrow();
    const renamed = s.rows.map((r, i) => (i === 0 ? { ...r, invoiceNumber: "other" } : r));
    expect(() => validateEdits(s.rows, renamed)).toThrow();
  });

  it("ne relit qu'une fois un client commun", async () => {
    const c = new FakePennylane();
    c.invoices.push({ ...structuredClone(c.invoices[0]), id: 2 });
    await extractOverdue(c, TODAY);
    expect(c.calls.filter((p) => p === "/customers/3")).toHaveLength(1);
  });

  it("bloque sur un identifiant de facture dupliqué", async () => {
    const c = new FakePennylane();
    c.invoices = [...c.invoices, ...c.invoices];
    await expect(extractOverdue(c, TODAY)).rejects.toThrow(/dupliqué/);
  });

  it("anciennes factures et bornes du jour de référence", async () => {
    const c = new FakePennylane();
    Object.assign(c.invoices[0], { date: "2020-01-01", deadline: "2020-02-01" });
    const s = await extractOverdue(c, TODAY);
    expect(s.rows).toHaveLength(2);
    expect(s.asOfDate).toBe("2026-10-08");
    expect(s.rows[0].daysPastDue).toBe(diffDays("2020-02-01", "2026-10-08"));
    Object.assign(c.invoices[0], { date: "2026-10-01", deadline: "2026-10-07" });
    expect((await extractOverdue(c, TODAY)).rows).toHaveLength(2);
    c.invoices[0].deadline = "2026-10-08";
    expect((await extractOverdue(c, TODAY)).rows).toEqual([]);
    c.invoices[0].deadline = "2026-10-09";
    expect((await extractOverdue(c, TODAY)).rows).toEqual([]);
  });

  it("n'applique aucune borne basse de date à l'API", async () => {
    const c = new FakePennylane();
    await extractOverdue(c, TODAY);
    const call = c.params.find((p) => p.path === "/customer_invoices");
    const filters = JSON.parse(String(call?.params?.filter)) as { field: string }[];
    expect(filters.filter((f) => f.field === "date")).toEqual([
      { field: "date", operator: "lteq", value: "2026-10-08" },
    ]);
  });

  it("bascule de date de référence et date invalide", async () => {
    const c = new FakePennylane();
    Object.assign(c.invoices[0], { date: "2026-12-01", deadline: "2026-12-31" });
    expect((await extractOverdue(c, "2026-12-31")).rows).toEqual([]);
    expect((await extractOverdue(c, "2027-01-01")).rows).toHaveLength(2);
    await expect(extractOverdue(c, "invalid")).rejects.toThrow();
  });

  it("donne le même résultat par lots bornés qu'en une fois", async () => {
    const c = new FakePennylane();
    for (let id = 2; id <= 7; id++) c.invoices.push({ ...structuredClone(c.invoices[0]), id });
    c.pageSize = 2;
    const reference = await extractOverdue(c, TODAY);
    const state = await startExtraction(c, TODAY);
    let steps = 0;
    while (state.phase !== "complete") {
      // Sérialisation entre deux lots, comme en base.
      Object.assign(
        state,
        JSON.parse(JSON.stringify(await advanceExtraction(c, state, { maxPages: 1, maxInvoices: 2 }))),
      );
      steps += 1;
    }
    const batched = toSnapshot(state);
    expect(steps).toBeGreaterThan(4);
    expect(batched.rows).toEqual(reference.rows);
    expect(batched.balances).toEqual(reference.balances);
    expect(batched.invoicesScanned).toBe(7);
  });

  it("bloque sur une pagination incomplète", async () => {
    const c = new FakePennylane();
    c.get = async <T>() => ({ items: [], has_more: true, next_cursor: null }) as T;
    await expect(extractOverdue(c, TODAY)).rejects.toThrow(/Pagination incomplète/);
  });
});
