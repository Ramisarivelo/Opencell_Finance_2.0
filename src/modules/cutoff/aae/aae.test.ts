import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { norm } from "@/lib/core/text";
import { CutoffExportError, workbookBuffer } from "../core/excel-export";
import { checkBalance } from "../core/journal";
import { fixtureRows } from "../core/test-fixtures";
import { errorsOf, type Row, warningsOf } from "../core/types";
import type { VatReferential } from "../core/vat";
import { applyAae, computeAaeRow, computeAaeTotals } from "./calc";
import { exportAae } from "./export";
import { aaeEngine } from "./index";
import { buildAaeJournal } from "./journal";
import { validateAae } from "./validation";

// Port de legacy/tests/test_cutoff_aae*.py (calcul, validation, journal, export, recette).
const CUTOFF = "2026-08-31";
const FIXTURE = "aae_aout_2026.csv";

function referential(entries: Record<string, string>): VatReferential {
  return Object.fromEntries(
    Object.entries(entries).map(([name, rate]) => [
      norm(name),
      { rate, name, invoiceDate: null, invoiceId: null },
    ]),
  );
}

const REF = referential({
  DEMOCLIENTAZ: "0.2",
  DEMOCLIENTAA: "0.2",
  DEMOCLIENTAC: "0",
  DEMOCLIENTAL: "0.2",
  DEMOCLIENTAF: "0.2",
});

function computedFixture(): Row[] {
  return applyAae(fixtureRows(FIXTURE), REF);
}

const BASE: Row = {
  Client: "DEMOCLIENTAA",
  "Libellé facture": "Avoir",
  "Montant HT": "100",
  "Code analytique": "ANA",
  "TVA %": "20 %",
  "N° compte": "706",
  "Date début": "01/08/2026",
  "Date fin": "31/08/2026",
  Raisons: "motif",
};

async function reopen(workbook: ExcelJS.Workbook): Promise<ExcelJS.Workbook> {
  const reopened = new ExcelJS.Workbook();
  await reopened.xlsx.load(await workbookBuffer(workbook));
  return reopened;
}

describe("calcul AAE", () => {
  it("reproduit les valeurs de référence et les totaux", () => {
    const frame = computedFixture();
    expect(frame.map((row) => row.TVA)).toEqual(["1000.00", "246.91", "0.00", "20.01", "2500.00"]);
    expect(frame.map((row) => row.TTC)).toEqual(["6000.00", "1481.47", "3333.33", "120.06", "15000.00"]);
    expect(computeAaeTotals(frame)).toEqual({
      totalHt: "22167.94",
      totalVat: "3766.92",
      totalTtc: "25934.86",
      coherent: true,
    });
  });

  it("accepte tous les formats de taux", () => {
    for (const rate of ["0,2", "0.2", "20", "20 %"]) {
      const row = computeAaeRow({ Client: "DEMOCLIENTAA", "Montant HT": "1234,56", "TVA %": rate }, REF);
      expect(row.vat?.toFixed(2)).toBe("246.91");
    }
  });

  it("n'invente pas de TVA pour un client inconnu", () => {
    const [row] = applyAae([{ Client: "NOUVEAU", "Montant HT": "100" }], REF);
    expect([row["TVA %"], row.TVA, row.TTC]).toEqual([null, null, null]);
    const [entered] = applyAae([{ Client: "NOUVEAU", "Montant HT": "100", "TVA %": "20 %" }], REF);
    expect([entered["TVA %"], entered.TVA]).toEqual(["0.2", "20.00"]);
    const [exempt] = applyAae([{ Client: "DEMOCLIENTAC", "Montant HT": "3333,33" }], REF);
    expect([exempt.TVA, exempt.TTC]).toEqual(["0.00", "3333.33"]);
  });

  it("est idempotent, ne modifie pas l'entrée et conserve les colonnes personnalisées", () => {
    const source = fixtureRows(FIXTURE).map((row) => ({ ...row, Commentaire: "note" }));
    const snapshot = structuredClone(source);
    const once = applyAae(source, REF);
    expect(source).toEqual(snapshot);
    expect(applyAae(once, REF)).toEqual(once);
    expect(once[0].Commentaire).toBe("note");
    expect(computeAaeTotals([...once, ...once, ...once, ...once]).totalHt).toBe("88671.76");
  });
});

describe("validation AAE", () => {
  it("la référence n'a que deux avertissements", () => {
    const result = validateAae(computedFixture(), CUTOFF, REF);
    expect(result.hasBlocking).toBe(false);
    expect(errorsOf(result)).toHaveLength(0);
    expect(warningsOf(result)).toHaveLength(2);
    expect(result.statuses).toEqual(["valide_avertissement", "valide", "valide", "valide", "valide"]);
    expect(new Set(warningsOf(result).map((p) => p.code))).toEqual(
      new Set(["A11_PERIOD_MISSING", "A13_REASON_MISSING"]),
    );
  });

  it("applique les règles bloquantes", () => {
    const cases: [Row, string][] = [
      [{ Client: "" }, "A1_CLIENT_MISSING"],
      [{ "Montant HT": "abc" }, "A3_AMOUNT_INVALID"],
      [{ "Montant HT": "-1" }, "A3_AMOUNT_NEGATIVE"],
      [{ "N° compte": "601" }, "A5_ACCOUNT_INVALID"],
      [{ "TVA %": "0 %" }, "A7_VAT_MISMATCH"],
      [{ "Date début": "31/08/2026", "Date fin": "01/08/2026" }, "A10_PERIOD_REVERSED"],
    ];
    for (const [changes, code] of cases) {
      const result = validateAae([{ ...BASE, ...changes }], CUTOFF, REF);
      expect(errorsOf(result).map((p) => p.code)).toContain(code);
      expect(result.statuses[0]).toBe("invalide");
    }
    const missing = validateAae([{ ...BASE, Client: "NOUVEAU", "TVA %": "" }], CUTOFF, REF);
    expect(errorsOf(missing).map((p) => p.code)).toContain("A6_VAT_MISSING");
    const after = validateAae(
      [{ ...BASE, "Date début": "01/09/2026", "Date fin": "30/09/2026" }],
      CUTOFF,
      REF,
    );
    expect(warningsOf(after).map((p) => p.code)).toContain("A12_START_AFTER_CUTOFF");
    expect(after.hasBlocking).toBe(false);
  });

  it("rend l'écart de taux non bloquant sur demande", () => {
    const result = validateAae([{ ...BASE, "TVA %": "0 %" }], CUTOFF, REF, {
      vatMismatchSeverity: "avertissement",
    });
    expect(result.hasBlocking).toBe(false);
    expect(warningsOf(result).map((p) => p.code)).toContain("A7_VAT_MISMATCH");
    expect(result.statuses).toEqual(["valide_avertissement"]);
  });

  it("client inconnu : taux saisi obligatoire, sinon avertissement", () => {
    const row: Row = { ...BASE, Client: "NOUVEAU", "TVA %": null };
    expect(validateAae([row], CUTOFF, REF).hasBlocking).toBe(true);
    const entered = validateAae([{ ...row, "TVA %": "20,00 %" }], CUTOFF, REF);
    expect(entered.hasBlocking).toBe(false);
    expect(warningsOf(entered).map((p) => p.code)).toContain("A8_CLIENT_UNKNOWN");
  });

  it("le doublon ne bloque que la seconde ligne", () => {
    const result = validateAae([BASE, { ...BASE }], CUTOFF, REF);
    expect(result.problems.filter((p) => p.code === "A14_DUPLICATE").map((p) => p.line)).toEqual([2]);
    expect(result.statuses).toEqual(["valide", "invalide"]);
  });

  it("taux suspect et contrôle d'import en avertissement", () => {
    const row: Row = { ...BASE, Client: "NOUVEAU", "TVA %": "40 %", "TVA fichier": "20" };
    const codes = warningsOf(validateAae([row], CUTOFF, REF)).map((p) => p.code);
    expect(codes).toEqual(
      expect.arrayContaining(["A8_CLIENT_UNKNOWN", "A9_VAT_SUSPECT", "A16_CONTROL_MISMATCH"]),
    );
  });
});

describe("journal AAE", () => {
  const frame = computedFixture();
  const validation = validateAae(frame, CUTOFF, REF);

  it("produit trois blocs équilibrés", () => {
    const journal = buildAaeJournal(frame, CUTOFF, validation.statuses, validation.hasBlocking);
    expect(journal.lines).toHaveLength(14);
    expect(journal.lines[0]).toMatchObject({
      account: "706",
      debit: "5000.00",
      credit: null,
      category: "SUTST-FR-T20",
      pieceLabel: "AAE 8",
      journalCode: "SI",
      family: "PL",
      date: "2026-08-31",
      sourceLine: 1,
      position: 0,
    });
    expect(checkBalance(journal.lines)).toEqual({
      totalDebit: "25934.86",
      totalCredit: "25934.86",
      difference: "0.00",
      balanced: true,
    });
    expect(journal.exportAllowed).toBe(true);
  });

  it("même libellé sur les trois écritures et TVA nulle omise", () => {
    const journal = buildAaeJournal(frame, CUTOFF, validation.statuses, validation.hasBlocking);
    const labels = journal.lines.filter((line) => line.sourceLine === 1).map((line) => line.lineLabel);
    expect(labels).toHaveLength(3);
    expect(new Set(labels).size).toBe(1);
    expect(labels[0]).toBe("DEMOCLIENTAZ - Support avancé \\ 01/01/26 - 31/01/2026\\ CLIENT DEMO");
    expect(journal.lines.filter((line) => line.account === "445871")).toHaveLength(4);
    expect(journal.lines.filter((line) => line.account === "7069")).toHaveLength(1);
  });

  it("options de configuration", () => {
    const journal = buildAaeJournal(frame, "30/09/2026", validation.statuses, false, {
      omitZeroVat: false,
      formatExcel: true,
    });
    expect(journal.lines).toHaveLength(15);
    expect(journal.lines[0].pieceLabel).toBe("AAE 9");
    expect(journal.lines[0].lineLabel).toContain(" -  ");
    expect(checkBalance(journal.lines).balanced).toBe(true);
  });

  it("exclut les lignes invalides et bloque l'export", () => {
    const invalid = frame.map((row, index) =>
      index === 0 ? { ...row, "Montant HT": "-1", TVA: "-0.20", TTC: "-1.20" } : row,
    );
    const result = validateAae(invalid, CUTOFF, REF);
    const journal = buildAaeJournal(invalid, CUTOFF, result.statuses, result.hasBlocking);
    expect(journal.lines.map((line) => line.sourceLine)).not.toContain(1);
    expect(journal.exportAllowed).toBe(false);
    expect(journal.hasBlocking).toBe(true);
  });

  it("montant nul : avertissement sans écriture", () => {
    const rows = applyAae(
      fixtureRows(FIXTURE).map((row, index) => (index === 0 ? { ...row, "Montant HT": "0" } : row)),
      REF,
    );
    const result = validateAae(rows, CUTOFF, REF);
    expect(warningsOf(result).map((p) => p.code)).toContain("A3_AMOUNT_ZERO");
    const journal = buildAaeJournal(rows, CUTOFF, result.statuses, result.hasBlocking);
    expect(journal.lines).toHaveLength(11);
    expect(checkBalance(journal.lines).balanced).toBe(true);
  });

  it("grille vide", () => {
    const result = validateAae([], CUTOFF, REF);
    const journal = buildAaeJournal([], CUTOFF, result.statuses, result.hasBlocking);
    expect(journal.lines).toEqual([]);
    expect(checkBalance(journal.lines).balanced).toBe(true);
  });
});

describe("export AAE", () => {
  const frame = computedFixture();
  const validation = validateAae(frame, CUTOFF, REF);
  const journal = buildAaeJournal(frame, CUTOFF, validation.statuses, validation.hasBlocking);

  it("valeurs, formats et filtres de référence", async () => {
    const book = await reopen(
      await exportAae({ computed: frame, journal, variant: "both", customColumns: [], report: null }),
    );
    expect(book.worksheets.map((sheet) => sheet.name)).toEqual(["AAE_Input", "AAE_Ecriture"]);
    const [input, entry] = book.worksheets;
    expect([input.rowCount, entry.rowCount]).toEqual([7, 17]);
    expect([3, 6, 7].map((column) => input.getCell(7, column).value)).toEqual([22167.94, 3766.92, 25934.86]);
    expect([6, 7].map((column) => entry.getCell(16, column).value)).toEqual([25934.86, 25934.86]);
    expect(entry.getCell("F17").value).toBe("Oui");
    expect(entry.getCell("A2").value).toBeInstanceOf(Date);
    expect(entry.getCell("F2").numFmt).toBe("#,##0.00");
    expect(input.getCell("E2").numFmt).toBe("0.00%");
    expect(input.getCell("E2").value).toBe(0.2);
    expect(entry.autoFilter).toBe("A1:I15");
    expect(input.autoFilter).toBe("A1:N6");
    expect((entry.getCell("A7").fill as ExcelJS.FillPattern).fgColor?.argb).toBe("FFE7E6E6");
    expect(entry.getCell("E2").alignment?.wrapText).toBe(true);
  });

  it("variantes, rapport et colonne personnalisée", async () => {
    const rows = frame.map((row) => ({ ...row, Commentaire: "=CMD()" }));
    for (const [variant, expected] of [
      ["input", ["AAE_Input"]],
      ["ecriture", ["AAE_Ecriture"]],
      ["both", ["AAE_Input", "AAE_Ecriture", "AAE_Import_Rapport"]],
    ] as const) {
      const book = await reopen(
        await exportAae({
          computed: rows,
          journal,
          variant,
          customColumns: [{ name: "Commentaire", kind: "texte" }],
          report: { Fichier: "=CMD()" },
        }),
      );
      expect(book.worksheets.map((sheet) => sheet.name)).toEqual(expected);
      const input = book.getWorksheet("AAE_Input");
      if (input) expect(input.getRow(1).values).toContain("Commentaire");
      const entry = book.getWorksheet("AAE_Ecriture");
      if (entry) expect(entry.getRow(1).values).not.toContain("Commentaire");
    }
  });

  it("refuse un journal bloquant, déséquilibré ou négatif", async () => {
    const blocked = { ...journal, hasBlocking: true };
    for (const variant of ["input", "ecriture", "both"] as const) {
      await expect(
        exportAae({ computed: frame, journal: blocked, variant, customColumns: [] }),
      ).rejects.toThrow(CutoffExportError);
    }
    const broken = {
      ...journal,
      lines: journal.lines.map((line, i) => (i === 0 ? { ...line, debit: "1.00" } : line)),
    };
    await expect(
      exportAae({ computed: frame, journal: broken, variant: "both", customColumns: [] }),
    ).rejects.toThrow(CutoffExportError);
    const negative = {
      ...journal,
      lines: journal.lines.map((line, i) => (i === 0 ? { ...line, debit: "-1.00" } : line)),
    };
    await expect(
      exportAae({ computed: frame, journal: negative, variant: "input", customColumns: [] }),
    ).rejects.toThrow(CutoffExportError);
  });

  it("grille vide", async () => {
    const empty = buildAaeJournal([], CUTOFF, [], false);
    const book = await reopen(
      await exportAae({ computed: [], journal: empty, variant: "both", customColumns: [] }),
    );
    expect(book.getWorksheet("AAE_Input")?.rowCount).toBe(2);
    expect(book.getWorksheet("AAE_Ecriture")?.rowCount).toBe(3);
  });

  it("clôture manuelle : pas d'extourne ni de période précédente", async () => {
    const ref = referential({ DEMOCLIENTAZ: "0.2" });
    const raw: Row[] = [
      {
        Client: "DEMOCLIENTAZ",
        "Libellé facture": "Avoir",
        "Montant HT": "5000",
        "Code analytique": "SUTST-FR-T20",
        "TVA %": "20 %",
        "N° compte": "706",
      },
    ];
    for (const closing of ["2026-08-31", "2026-09-30"]) {
      const rows = applyAae(raw, ref);
      const result = validateAae(rows, closing, ref);
      expect(result.hasBlocking).toBe(false);
      const entries = buildAaeJournal(rows, closing, result.statuses, result.hasBlocking);
      const book = await reopen(
        await exportAae({ computed: rows, journal: entries, variant: "ecriture", customColumns: [] }),
      );
      const sheet = book.getWorksheet("AAE_Ecriture") as ExcelJS.Worksheet;
      expect(sheet.rowCount).toBe(6);
      expect([2, 3, 4].map((r) => sheet.getCell(r, 3).value)).toEqual(["706", "419800", "445871"]);
      expect([2, 3, 4].map((r) => sheet.getCell(r, 4).value)).toEqual(
        Array(3).fill(`AAE ${Number(closing.slice(5, 7))}`),
      );
      expect([2, 3, 4].map((r) => sheet.getCell(r, 6).value)).toEqual([5000, null, 1000]);
      expect([2, 3, 4].map((r) => sheet.getCell(r, 7).value)).toEqual([null, 6000, null]);
    }
  });
});

describe("recette AAE de bout en bout", () => {
  it("grille → calcul → validation → journal → export", async () => {
    const rows = fixtureRows(FIXTURE);
    expect(rows).toHaveLength(5);
    const context = { month: "2026-08", closingDate: CUTOFF, vat: REF };
    const computed = aaeEngine.compute(rows, context);
    expect(computeAaeTotals(computed)).toMatchObject({
      totalHt: "22167.94",
      totalVat: "3766.92",
      totalTtc: "25934.86",
    });
    const validation = aaeEngine.validate(computed, context);
    expect(validation.hasBlocking).toBe(false);
    expect(warningsOf(validation)).toHaveLength(2);
    const journal = aaeEngine.buildJournal(computed, context, validation);
    expect(journal.lines).toHaveLength(14);
    expect(checkBalance(journal.lines).balanced).toBe(true);
    const book = await reopen(await exportAae({ computed, journal, variant: "both", customColumns: [] }));
    expect(book.worksheets.map((sheet) => sheet.name)).toEqual(["AAE_Input", "AAE_Ecriture"]);
    expect(book.getWorksheet("AAE_Input")?.rowCount).toBe(7);
    const entry = book.getWorksheet("AAE_Ecriture") as ExcelJS.Worksheet;
    expect(entry.rowCount).toBe(17);
    expect(entry.getCell("F16").value).toBe(25934.86);
    expect(entry.getCell("G16").value).toBe(25934.86);
  });

  it("montant négatif : export refusé", async () => {
    const rows = applyAae(
      fixtureRows(FIXTURE).map((row, index) => (index === 0 ? { ...row, "Montant HT": "-1" } : row)),
      REF,
    );
    const validation = validateAae(rows, CUTOFF, REF);
    expect(validation.hasBlocking).toBe(true);
    const journal = buildAaeJournal(rows, CUTOFF, validation.statuses, validation.hasBlocking);
    await expect(exportAae({ computed: rows, journal, variant: "both", customColumns: [] })).rejects.toThrow(
      CutoffExportError,
    );
  });
});
