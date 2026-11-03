import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { DIMENSION_SHEET_NAMES, parseCustomerDimension, type Sheets } from "./dimension";
import { findDuplicateGroups } from "./duplicates";
import { buildReferentialSeed } from "./model";

/**
 * Construction sur la structure RÉELLE du classeur « Customer_full.xlsx » (local, non versionné) : sa feuille
 * `Revenue_database` (238 000 lignes : client final, client facturé, codes) tient lieu de Fact_Revenue, ses
 * dimensions de référentiel. Elle vérifie les cas métier connus (IDFm / Worldline, RTTB / Régie) sur les vraies
 * données, sans dépendre de la base ni de Power BI. Ignoré si le fichier est absent.
 */
const FILE = "data/clients/Customer_full.xlsx";

describe.skipIf(!existsSync(FILE))("structure réelle (Customer_full.xlsx)", () => {
  it("rattache chaque code à son client final réel et sépare client final et client facturé", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(FILE, {
      worksheets: "emit",
      sharedStrings: "cache",
    });
    const sheets: Sheets = {};
    const facts: FactRevenueLine[] = [];
    for await (const sheet of reader) {
      const ws = sheet as typeof sheet & { name: string };
      const revenue = ws.name === "Revenue_database";
      if (!revenue && !DIMENSION_SHEET_NAMES.includes(ws.name)) continue;
      const rows: (string | number | null)[][] = [];
      let header: string[] | null = null;
      for await (const r of ws) {
        const values = (r.values as unknown[]).slice(1).map((v) => {
          const x =
            v && typeof v === "object" && "result" in (v as object) ? (v as { result: unknown }).result : v;
          return (x && typeof x === "object" && !(x instanceof Date) ? null : (x ?? null)) as
            | string
            | number
            | null;
        });
        if (!revenue) {
          rows.push(values);
          continue;
        }
        if (!header) {
          header = values.map((v) => String(v).toLowerCase());
          continue;
        }
        const get = (n: string) => (values[(header as string[]).indexOf(n)] as string | null) ?? null;
        facts.push({
          invoiceId: `F${facts.length}`,
          invoiceLineId: "1",
          endCustomer: get("end customer"),
          billableCustomer: get("billable customer"),
          shortCode: get("short code"),
          longCode: get("long code"),
          project: get("project"),
          revenueCategory: null,
          revenueSubCategory: null,
          vatRate: null,
          invoiceDate: "2026-09-15",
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
          currency: null,
          dealStatus: null,
          salesStatus: null,
          scenario: null,
          source: get("source"),
          period: null,
          transType: "Invoice",
        });
      }
      if (!revenue) sheets[ws.name] = rows;
    }
    const { data } = parseCustomerDimension(sheets);
    const { seed, anomalies } = buildReferentialSeed({ today: "2026-11-03", facts, dimension: data });
    const end = (name: string) => seed.endCustomers.find((e) => e.name.toLowerCase() === name.toLowerCase());
    const bill = (name: string) => seed.billables.find((b) => b.name.toLowerCase() === name.toLowerCase());

    // IDFm et Worldline : deux clients finaux distincts (IDF, WOR), un client facturé Worldline relié à Pennylane.
    expect(end("IDFm")).toMatchObject({ shortCode: "IDF", billable: "Worldline" });
    expect(end("Worldline")).toMatchObject({ shortCode: "WOR", billable: "Worldline" });
    expect(seed.lines.filter((l) => l.endCustomer === end("IDFm")?.name).map((l) => l.longCode)).toEqual(
      expect.arrayContaining(["SUIDF-FR-XXX", "PSIDF-FR-XXX"]),
    );
    expect(bill("Worldline")).toMatchObject({ pennylaneCustomerId: "111936319", paymentDelayDays: 60 });
    // RTTB : le nom Pennylane est la dénomination légale du client facturé, pas un autre client.
    expect(bill("RTTB")?.aliases.map((a) => a.alias)).toContain(
      "REGIE DES TRANSPORTS DU TERRITOIRE DE BELFORT",
    );
    expect(seed.billables.some((b) => b.name === "REGIE DES TRANSPORTS DU TERRITOIRE DE BELFORT")).toBe(
      false,
    );
    // Plus de doublon probable parmi les clients finaux et les clients facturés.
    const names = (items: { name: string }[]) => items.map((e, i) => ({ id: String(i), name: e.name }));
    expect(findDuplicateGroups(names(seed.endCustomers))).toEqual([]);
    expect(findDuplicateGroups(names(seed.billables))).toEqual([]);
    // Les codes hors périmètre (NA…, XF…, FA…) sont écartés, pas rattachés à un client.
    expect(anomalies.find((a) => a.code === "OUT_OF_SCOPE")?.count).toBeGreaterThan(0);
    expect(seed.lines.every((l) => /^(SU|PS)/i.test(l.longCode) || l.kind)).toBe(true);
    console.log(
      `Structure réelle : ${seed.endCustomers.length} clients finaux, ${seed.billables.length} clients facturés, ` +
        `${seed.lines.length} lignes (${anomalies.map((a) => `${a.code}=${a.count}`).join(", ")})`,
    );
  }, 300_000);
});
