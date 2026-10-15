import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { toNumber } from "@/lib/core/money";
import { allDates, snapshot } from "./test-fixtures";
import type { OverdueLine } from "./types";
import { canonical, FIELDS, isDateFormat, prepareWorkbook, readWorksheet } from "./workbook-merge";

// Port de legacy/tests/test_overdue_cloud.py (partie classeur).

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);

function fieldValues(row: OverdueLine) {
  return [
    row.invoiceNumber,
    row.lineId,
    toNumber(row.amountInclVat),
    toNumber(row.baseAmountExVat),
    utc(row.invoiceDate),
    utc(row.dueDate),
    row.customer,
    utc(row.expectedDate),
  ];
}

async function buildWorkbook(
  rows: OverdueLine[],
  edit?: (ws: ExcelJS.Worksheet) => void,
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("overdue_invoices");
  ws.addTable({
    name: "Overdue_invoices_XLS",
    ref: "A1",
    headerRow: true,
    columns: FIELDS.map((name) => ({ name })),
    rows: rows.map(fieldValues),
  });
  edit?.(ws);
  wb.addWorksheet("Revenue").getCell("A1").value = { formula: "SUM(1,2)" } as ExcelJS.CellFormulaValue;
  // exceljs marque toute table « totalsRowShown=1 » ; Excel et openpyxl écrivent 0 sans ligne de totaux.
  return setTableAttribute(
    new Uint8Array(await wb.xlsx.writeBuffer()),
    'totalsRowShown="1"',
    'totalsRowShown="0"',
  );
}

async function setTableAttribute(content: Uint8Array, from: string, to: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(content);
  const xml = (await zip.file("xl/tables/table1.xml")?.async("string")) ?? "";
  zip.file("xl/tables/table1.xml", xml.replace(from, to));
  return zip.generateAsync({ type: "uint8array" });
}

async function fixture() {
  const s = await snapshot();
  return { s, data: await buildWorkbook(s.rows) };
}

async function parts(content: Uint8Array): Promise<Map<string, string>> {
  const zip = await JSZip.loadAsync(content);
  const out = new Map<string, string>();
  for (const name of Object.keys(zip.files)) {
    if (!zip.files[name].dir) out.set(name, await zip.files[name].async("string"));
  }
  return out;
}

describe("classeur Revenue / overdue_invoices", () => {
  it("met à jour la date seule, ajoute une ligne, préserve le reste et ne réécrit rien sans changement", async () => {
    const { s, data } = await fixture();
    const edited = allDates(s.rows, "2028-01-01");
    const added = { ...edited[0], lineId: "12" };
    const { content, counts } = await prepareWorkbook(data, [...edited, added]);
    expect(counts).toEqual({ added_rows: 1, updated_rows: 2, unchanged_rows: 0 });

    const sheet = await readWorksheet(content, "overdue_invoices");
    expect(sheet.cell("H2")).toEqual({ kind: "date", iso: "2028-01-01" });
    expect(sheet.cell("A4")).toEqual({ kind: "string", text: "OPEN-1" });
    expect(sheet.cell("C4")).toEqual({ kind: "number", text: "60" });
    expect(sheet.cell("E4")).toEqual({ kind: "date", iso: "2026-07-01" });
    expect(await sheet.tables()).toEqual([{ name: "Overdue_invoices_XLS", ref: "A1:H4" }]);

    const before = await parts(data);
    const after = await parts(content);
    for (const [name, text] of before) {
      if (name === "xl/worksheets/sheet1.xml" || name === "xl/tables/table1.xml") continue;
      expect(after.get(name), name).toBe(text);
    }
    // Pas de déclaration d'espace de noms parasite sur les cellules créées.
    expect(after.get("xl/worksheets/sheet1.xml")).not.toMatch(/<c [^>]*xmlns=/);

    const again = await prepareWorkbook(content, [...edited, added]);
    expect(again.content).toBe(content);
    expect(again.counts.unchanged_rows).toBe(3);
  });

  it("bloque sur un conflit, une clé dupliquée ou une feuille absente ; complète une date vide", async () => {
    const { s, data } = await fixture();
    const different = s.rows.map((r, i) => (i === 0 ? { ...r, amountInclVat: "200" } : r));
    await expect(prepareWorkbook(data, different)).rejects.toThrow(/Conflit/);

    const blank = await buildWorkbook(s.rows, (ws) => {
      ws.getCell("H2").value = null;
    });
    expect((await prepareWorkbook(blank, s.rows)).counts.updated_rows).toBe(1);

    const duplicated = await buildWorkbook(s.rows, (ws) => {
      ws.getCell("B3").value = ws.getCell("B2").value;
    });
    await expect(prepareWorkbook(duplicated, s.rows)).rejects.toThrow(/dupliquées/);
    await expect(prepareWorkbook(data, s.rows, "missing")).rejects.toThrow(/Feuille absente/);
  });

  it("refuse d'étendre une table avec ligne de totaux", async () => {
    const { s, data } = await fixture();
    const totals = await setTableAttribute(data, 'totalsRowShown="0"', 'totalsRowCount="1"');
    const added = [...s.rows, { ...s.rows[0], lineId: "12" }];
    await expect(prepareWorkbook(totals, added)).rejects.toThrow(/totaux/);
  });

  it("bloque une formule dans les colonnes de saisie", async () => {
    const s = await snapshot();
    const withFormula = await buildWorkbook(s.rows, (ws) => {
      ws.getCell("C2").value = { formula: "50+10", result: 60 } as ExcelJS.CellFormulaValue;
    });
    await expect(prepareWorkbook(withFormula, s.rows)).rejects.toThrow(/Formule/);
  });

  it("canonise montants, dates et identifiants comme l'ancienne application", () => {
    expect(canonical("Amount Incl VAT", "1 234,50")).toBe("1234.5");
    expect(canonical("Amount Incl VAT", { kind: "number", text: "60.00" })).toBe("60");
    expect(canonical("Invoice date", "07/10/2026")).toBe("2026-10-07");
    expect(canonical("Invoice date", "2026-10-07 00:00:00")).toBe("2026-10-07");
    expect(() => canonical("Invoice date", { kind: "number", text: "46302" })).toThrow(/Date invalide/);
    expect(canonical("Invoice Line ID", { kind: "number", text: "10" })).toBe("10");
    expect(() => canonical("Invoice Line ID", { kind: "number", text: "10.5" })).toThrow(/entier/);
    expect(canonical("Billable customer", "  ")).toBeNull();
    expect(isDateFormat("dd/mm/yyyy")).toBe(true);
    expect(isDateFormat('#,##0.00 "€"')).toBe(false);
    expect(isDateFormat("[$-409]General")).toBe(false);
  });
});
