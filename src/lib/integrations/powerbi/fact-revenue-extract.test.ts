import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { createTestDb } from "@/lib/db/testing";
import type { DaxRow } from "./client";
import {
  dedupeRealRows,
  extractRealFactRevenue,
  groupPeriods,
  loadFactRevenue,
  loadFactRevenueRows,
  periodFilter,
  periodKindOf,
  rawCellStats,
  storeFactRevenueSnapshot,
} from "./fact-revenue";

/** Ligne DAX brute (clés = noms de colonnes de Fact_Revenue). */
function raw(overrides: Record<string, unknown>): DaxRow {
  return {
    "Invoice ID": "F1",
    "Invoice Line ID": "1",
    "End customer": "Acme",
    "Billable customer": "Acme SAS",
    "Short code": "AC",
    "Long code": "SU-ACME-01",
    Project: "Plateforme",
    "Revenue category": "Licensing",
    "Revenue sub-category": "License",
    "VAT rate": 0.2,
    "Invoice date": "2026-11-15T00:00:00",
    "Accrual date": null,
    "Period start date": "2026-12-01T00:00:00",
    "Period end date": "2027-11-30T00:00:00",
    "Due date": null,
    "Date paid": null,
    "Payment terms": null,
    "Payment status": null,
    "Base Amount Ex VAT": 12000,
    "Amount VAT": null,
    "Amount Inc VAT": null,
    Currency: "EUR",
    "Deal status": null,
    "Sales status": null,
    Scenario: "Base case",
    Source: "Pennylane",
    Period: "2026-12",
    TransType: "Invoice",
    MRR: "1000",
    ...overrides,
  };
}

/**
 * Faux Power BI : répond au sondage de colonnes, à la liste des Period distinctes et aux requêtes de
 * lignes filtrées par `Period IN { … }` (la forme texte du filtre produit par l'extracteur).
 */
function fakePowerBi(rows: DaxRow[], options: { maxRows?: number } = {}) {
  const queries: string[] = [];
  const run = async (query: string): Promise<DaxRow[]> => {
    queries.push(query);
    if (query.includes("TOPN(1")) return [rows[0]];
    if (
      query.includes("DISTINCT(SELECTCOLUMNS(FILTER") &&
      query.includes('"p"') &&
      !query.includes("LEFT(")
    ) {
      return [...new Set(rows.map((r) => r.Period))].map((p) => ({ p }));
    }
    if (query.includes("LEFT(")) throw new Error("découpage par code non attendu dans ce test");
    const list = /\[Period\] IN \{ ([^}]*) \}/.exec(query);
    let selected = rows;
    if (list) {
      const wanted = new Set([...list[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]));
      selected = rows.filter((r) => wanted.has(String(r.Period)));
    } else if (query.includes("ISBLANK")) {
      selected = rows.filter((r) => r.Period === null || r.Period === "");
    }
    if (options.maxRows && selected.length > options.maxRows) throw new Error("trop de lignes");
    return selected;
  };
  return { run, queries };
}

describe("filtre de Period", () => {
  it("détecte le type de la colonne depuis une valeur", () => {
    expect(periodKindOf("2026-07-01T00:00:00")).toBe("date");
    expect(periodKindOf(202607)).toBe("number");
    expect(periodKindOf("2026-07")).toBe("text");
    expect(periodKindOf(undefined)).toBe("text");
  });

  it("construit un filtre DAX par type (texte, nombre, date, vide)", () => {
    expect(periodFilter("text", ["2026-07", "2026-08"])).toContain('IN { "2026-07", "2026-08" }');
    expect(periodFilter("number", [202607, 202608])).toContain("IN { 202607, 202608 }");
    const date = periodFilter("date", ["2026-07-01T00:00:00", "2026-12-01T00:00:00"]);
    expect(date).toContain("DATE(2026, 7, 1)");
    expect(date).toContain("DATE(2027, 1, 1)");
    expect(periodFilter("text", ["2026-07", null])).toContain("ISBLANK");
    expect(periodFilter("date", [null])).toContain("ISBLANK");
  });

  it("regroupe les valeurs par année de Period, illisibles et vides à part", () => {
    const groups = groupPeriods(["2026-12", "2027-01", "2027-02", "n'importe quoi", null]);
    expect(groups.map((g) => [g.label, g.values.length])).toEqual([
      ["2026", 1],
      ["2027", 2],
      ["période illisible", 1],
      ["sans période", 1],
    ]);
  });
});

describe("extraction du réel Fact_Revenue (MRR par Period)", () => {
  // Facture annuelle datée en 2026 dont les douze Period vont de 2026-12 à 2027-11, dupliquée par scénario.
  const months = ["2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05"];
  const rows: DaxRow[] = months.flatMap((month) =>
    ["Base case", "Sales case"].map((scenario) => raw({ Period: month, Scenario: scenario })),
  );

  it("renvoie les lignes de Period postérieures à l'année de la facture, sans les perdre", async () => {
    const { run } = fakePowerBi(rows);
    const result = await extractRealFactRevenue(run, "ds");
    // Une ligne par Period (6), les copies de scénario sont repliées (6 doublons).
    expect(result.lines).toHaveLength(6);
    expect(result.lines.map((l) => l.periodMonth).sort()).toEqual(months);
    expect(result.lines.every((l) => l.mrr === "1000.00")).toBe(true);
    expect(result.hasMrrColumn).toBe(true);
    expect(result.stats.collapsed).toBe(6);
    expect(result.warnings.join(" ")).toContain("6 ligne(s) réelle(s) en double");
    // Statistiques brutes comparables à Power BI : les deux scénarios restent visibles.
    const base = result.stats.rawCells.filter((c) => c.scenario === "Base case");
    const sales = result.stats.rawCells.filter((c) => c.scenario === "Sales case");
    expect(base.reduce((a, c) => a + Number(c.mrr), 0)).toBe(6000);
    expect(sales.reduce((a, c) => a + Number(c.mrr), 0)).toBe(6000);
  });

  it("interroge par groupes de Period (2026, 2027), pas par date de facture", async () => {
    const { run, queries } = fakePowerBi(rows);
    await extractRealFactRevenue(run, "ds");
    const rowQueries = queries.filter((q) => q.includes("SELECTCOLUMNS(") && q.includes('"Invoice ID"'));
    expect(rowQueries).toHaveLength(2);
    expect(rowQueries.every((q) => q.includes("[Period] IN {"))).toBe(true);
    expect(rowQueries.some((q) => q.includes("Invoice date] >="))).toBe(false);
  });

  it("garde des lignes de même facture et de Period différentes, écarte les copies exactes", () => {
    const base = {
      invoiceId: "A",
      invoiceLineId: "1",
      longCode: "X",
      revenueSubCategory: "S",
      endCustomer: "C",
      baseAmountExVat: "1200.00",
    } as FactRevenueLine;
    const lines = [
      { ...base, periodMonth: "2026-01", mrr: "100.00", scenario: "Base case" },
      { ...base, periodMonth: "2026-02", mrr: "100.00", scenario: "Base case" },
      { ...base, periodMonth: "2026-01", mrr: "100.00", scenario: "Sales case" },
      { ...base, periodMonth: "2026-01", mrr: "50.00", scenario: "Sales case" },
    ] as FactRevenueLine[];
    const { lines: kept, collapsed } = dedupeRealRows(lines);
    expect(collapsed).toBe(1);
    expect(kept).toHaveLength(3);
  });

  it("lit les formats de Period et le MRR texte (virgule, espace)", async () => {
    const { run } = fakePowerBi([
      raw({ Period: "202607", MRR: "1 234,50" }),
      raw({ "Invoice Line ID": "2", Period: "07/2026", MRR: "(10,00)" }),
      raw({ "Invoice Line ID": "3", Period: "Sept-26", MRR: "n/a" }),
      raw({ "Invoice Line ID": "4", Period: "n'importe quoi", MRR: "5" }),
    ]);
    const { lines, warnings } = await extractRealFactRevenue(run, "ds");
    const byLine = new Map(lines.map((l) => [l.invoiceLineId, l]));
    expect(byLine.get("1")).toMatchObject({ periodMonth: "2026-07", mrr: "1234.50" });
    expect(byLine.get("2")).toMatchObject({ periodMonth: "2026-07", mrr: "-10.00" });
    expect(byLine.get("3")).toMatchObject({ periodMonth: "2026-09", mrr: null });
    expect(byLine.get("4")).toMatchObject({ periodMonth: null, mrr: "5.00" });
    expect(warnings.join(" ")).toContain("MRR illisible");
    expect(warnings.join(" ")).toContain("période illisible");
  });

  it("signale l'absence de la colonne MRR", async () => {
    const { MRR: _m, ...withoutMrr } = raw({});
    const { run } = fakePowerBi([withoutMrr]);
    const result = await extractRealFactRevenue(run, "ds");
    expect(result.hasMrrColumn).toBe(false);
    expect(result.warnings.join(" ")).toContain("colonne MRR est absente");
  });
});

describe("instantané réel : lignes par période, vue par facture à la lecture", () => {
  it("stocke une ligne par période et replie par facture pour les autres modules", async () => {
    const db = await createTestDb();
    const rows = ["2026-01", "2026-02", "2026-03"].map(
      (m) =>
        ({
          invoiceId: "F1",
          invoiceLineId: "1",
          endCustomer: "Acme",
          billableCustomer: null,
          shortCode: null,
          longCode: "P-1",
          project: null,
          revenueCategory: "Licensing",
          revenueSubCategory: "License",
          vatRate: "0.2",
          invoiceDate: "2026-01-05",
          accrualDate: null,
          periodStartDate: "2026-01-01",
          periodEndDate: "2026-03-31",
          dueDate: null,
          datePaid: null,
          paymentTerms: null,
          paymentStatus: null,
          baseAmountExVat: "3000.00",
          amountVat: null,
          amountIncVat: null,
          currency: "EUR",
          dealStatus: null,
          salesStatus: null,
          scenario: "Base case",
          source: "Pennylane",
          period: `${m}-01`,
          transType: "Invoice",
          periodMonth: m,
          mrr: "1000.00",
        }) satisfies FactRevenueLine,
    );
    await storeFactRevenueSnapshot(db, {
      datasetId: "ds",
      actor: "t@example.test",
      lines: rows,
      stats: {
        rawCells: rawCellStats(rows),
        emptyMrr: 0,
        unreadableMrr: 0,
        unreadablePeriod: 0,
        collapsed: 0,
      },
    });
    const all = await loadFactRevenueRows(db);
    expect(all.lines).toHaveLength(3);
    expect(all.lines.map((l) => l.mrr)).toEqual(["1000.00", "1000.00", "1000.00"]);
    expect(all.snapshot?.hasMrrColumn).toBe(true);
    expect(all.snapshot?.stats?.rawCells.reduce((a, c) => a + Number(c.mrr), 0)).toBe(3000);
    // Facturation, FAE, retards : une ligne par facture (le montant HT n'est pas triplé).
    const invoices = await loadFactRevenue(db);
    expect(invoices.lines).toHaveLength(1);
    expect(invoices.lines[0].baseAmountExVat).toBe("3000.00");
  });
});
