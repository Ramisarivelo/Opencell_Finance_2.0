import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { detectTable } from "../core/detection";
import { CutoffExportError } from "../core/excel-export";
import { checkBalance } from "../core/journal";
import type { Row } from "../core/types";
import { readCsvText } from "../core/workbook-reader";
import { applyCca, computeCcaRow, computeCcaTotals, periodDays, remainingDays } from "./calc";
import { exportCca } from "./export";
import { CcaImportError, reconcileCca, toCcaRows } from "./import";
import { ccaEngine } from "./index";
import { buildCcaJournal, type CcaJournalConfig } from "./journal";
import { CCA_CALCULATED_KEY, CCA_SPEC } from "./schema";
import { validateCca } from "./validation";

// Port de legacy/tests/test_cca_journal.py, test_cca_validation.py, test_cutoff_cca_import.py,
// test_cutoff_cca_export.py, test_cutoff_cca_integration.py et des tests CCA de test_cutoff_socle.py.
const CLOSE = "2026-08-31";

function baseRow(changes: Row = {}): Row {
  return {
    "Date facture": "2026-04-01",
    Fournisseur: "FOURNISSEUR",
    "Date début": "2026-01-01",
    "Date fin": "2026-12-31",
    "N° compte": "6168",
    "Montant HT": "100,00",
    Analytique: "GAXXX",
    Note: "",
    ...changes,
  };
}

const codes = (items: { code: string }[]) => new Set(items.map((item) => item.code));
const errors = (rows: Row[], config = {}) =>
  codes(validateCca(rows, CLOSE, config).problems.filter((p) => p.severity === "bloquant"));
const warnings = (rows: Row[]) =>
  codes(validateCca(rows, CLOSE).problems.filter((p) => p.severity === "avertissement"));

function prepared(rows: Row[], close = CLOSE, config: CcaJournalConfig = {}) {
  const frame = applyCca(rows, close);
  const validation = validateCca(frame, close);
  return {
    frame,
    validation,
    journal: buildCcaJournal(frame, close, validation.statuses, validation.hasBlocking, config),
  };
}

async function reopen(workbook: ExcelJS.Workbook) {
  const copy = new ExcelJS.Workbook();
  await copy.xlsx.load((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
  return copy;
}

describe("calcul CCA", () => {
  it("reproduit les lignes de référence", () => {
    const result = computeCcaRow(
      { "Montant HT": "1128,59", "Date début": "2026-01-01", "Date fin": "2026-12-31" },
      CLOSE,
    );
    expect([result.joursPeriode, result.joursRestants]).toEqual([365, 122]);
    expect([result.cca?.toFixed(2), result.charge?.toFixed(2)]).toEqual(["377.23", "751.36"]);
    const future = computeCcaRow(
      { "Montant HT": "7348,32", "Date début": "2026-10-01", "Date fin": "2026-12-31" },
      CLOSE,
    );
    expect([future.joursPeriode, future.joursRestants]).toEqual([92, 92]);
    expect([future.cca?.toFixed(2), future.charge?.toFixed(2)]).toEqual(["7348.32", "0.00"]);
  });

  it("gère bornes, bissextile et forçage", () => {
    expect(periodDays("2028-01-01", "2028-12-31")).toBe(366);
    expect(remainingDays(CLOSE, CLOSE, CLOSE)).toBe(0);
    expect(remainingDays("2026-09-01", "2026-09-01", CLOSE)).toBe(1);
    const row = {
      "Montant HT": "22313,25",
      "Date début": "2026-02-01",
      "Date fin": "2026-02-28",
      "CCA forcé": "10000",
    };
    expect(computeCcaRow(row, CLOSE).cca?.toFixed(2)).toBe("10000.00");
    expect(computeCcaRow(row, CLOSE).ccaCalcule?.toFixed(2)).toBe("0.00");
    expect(computeCcaRow(row, CLOSE, { forceEnabled: false }).cca?.toFixed(2)).toBe("0.00");
  });

  it("couvre les variantes de période", () => {
    expect(computeCcaRow(baseRow(), CLOSE).joursRestants).toBe(122);
    expect(
      computeCcaRow(baseRow({ "Date début": "2026-09-01", "Date fin": "2026-09-30" }), CLOSE).joursRestants,
    ).toBe(30);
    expect(
      computeCcaRow(baseRow({ "Date début": "2026-01-01", "Date fin": "2026-01-31" }), CLOSE).cca?.toFixed(2),
    ).toBe("0.00");
    expect(
      computeCcaRow(
        baseRow({ "Date début": "2026-09-01", "Date fin": "2026-09-01" }),
        CLOSE,
      ).prorata?.toFixed(4),
    ).toBe("1.0000");
    expect(
      computeCcaRow(baseRow({ "Date début": "2024-02-01", "Date fin": "2024-02-29" }), "2024-01-31")
        .joursPeriode,
    ).toBe(29);
    expect(
      computeCcaRow(baseRow({ "Date début": "2026-01-01", "Date fin": "2030-12-31" }), CLOSE).joursPeriode,
    ).toBeGreaterThan(1800);
  });

  it("est idempotent, totalise et laisse vide une ligne incomplète", () => {
    const once = applyCca(
      [{ "Montant HT": "123965,85", "Date début": "2026-01-01", "Date fin": "2026-12-31", X: "x" }],
      CLOSE,
    );
    expect(applyCca(once, CLOSE)).toEqual(once);
    expect(once[0].X).toBe("x");
    expect(once[0].Prorata).toBe("0.3342");
    expect(once[0][CCA_CALCULATED_KEY]).toBe(once[0].CCA);
    const totals = computeCcaTotals(once);
    expect(totals.totalHt).toBe("123965.85");
    expect(totals.coherent).toBe(true);
    const incomplete = applyCca(
      [{ "Montant HT": "100,00", "Date début": null, "Date fin": "2026-12-31" }],
      CLOSE,
    );
    expect(incomplete[0].CCA).toBeNull();
  });

  it("garde l'identité des totaux sur cent lignes", () => {
    const rows = Array.from({ length: 100 }, (_, i) =>
      baseRow({ Fournisseur: `F${i}`, "Montant HT": "10.01" }),
    );
    const { frame, journal } = prepared(rows);
    const totals = computeCcaTotals(frame);
    expect(totals.totalHt).toBe("1001.00");
    expect(totals.coherent).toBe(true);
    expect(journal.lines).toHaveLength(200);
    expect(checkBalance(journal.lines).balanced).toBe(true);
  });
});

describe("validation CCA", () => {
  it("valide une ligne correcte", () => {
    const result = validateCca([baseRow()], CLOSE);
    expect(result.hasBlocking).toBe(false);
    expect(result.statuses[0]).toBe("valide");
  });

  it("contrôle champs obligatoires et montant", () => {
    const found = errors([
      baseRow({ Fournisseur: "", Analytique: "", "Montant HT": "abc", "N° compte": "6" }),
    ]);
    for (const code of ["K1_SUPPLIER_MISSING", "K2_AMOUNT_INVALID", "K4_ACCOUNT_INVALID"])
      expect(found.has(code)).toBe(true);
    expect(warnings([baseRow({ "Montant HT": "0" })]).has("K2_AMOUNT_ZERO")).toBe(true);
  });

  it("refuse le 486 et le HT négatif", () => {
    const result = validateCca([baseRow({ "N° compte": "486" })], CLOSE);
    const error = result.problems.find((item) => item.code === "K4_ACCOUNT_INVALID");
    expect(error?.message).toContain("486 est ajouté automatiquement");
    expect(errors([baseRow({ "Montant HT": "-1" })]).has("K2_AMOUNT_NEGATIVE")).toBe(true);
    expect(
      errors([baseRow({ "Montant HT": "-1" })], { rejectNegativeHt: false }).has("K2_AMOUNT_NEGATIVE"),
    ).toBe(false);
  });

  it("contrôle période et date facture", () => {
    expect(
      errors([baseRow({ "Date début": "2027-01-01", "Date fin": "2026-01-01" })]).has("K6_PERIOD_REVERSED"),
    ).toBe(true);
    expect(errors([baseRow({ "Date facture": "n/a" })]).has("K10_INVOICE_INVALID")).toBe(true);
    expect(warnings([baseRow({ "Date facture": null })]).has("K10_INVOICE_MISSING")).toBe(true);
    expect(warnings([baseRow({ "Date facture": "2026-09-01" })]).has("K10_INVOICE_AFTER_CUTOFF")).toBe(true);
    const old = validateCca([baseRow({ "Date facture": "1907-06-23" })], CLOSE).problems;
    expect(old.find((item) => item.code === "K10_INVOICE_TOO_OLD")?.message).toBe(
      "date facture aberrante (23/06/1907)",
    );
    const fnp = validateCca([baseRow({ "Date facture": "FNP" })], CLOSE);
    expect(fnp.hasBlocking).toBe(false);
    expect(codes(fnp.problems).has("K10_INVOICE_FNP")).toBe(true);
  });

  it("signale sans CCA, CCA total et période longue", () => {
    const finished = validateCca([baseRow({ "Date début": "2026-01-01", "Date fin": "2026-01-31" })], CLOSE);
    expect(finished.statuses[0]).toBe("sans_cca");
    expect(codes(finished.problems).has("K7_NO_CCA")).toBe(true);
    const future = validateCca([baseRow({ "Date début": "2026-09-01", "Date fin": "2026-09-30" })], CLOSE);
    expect(codes(future.problems).has("K8_CCA_FULL")).toBe(true);
    const long = validateCca([baseRow({ "Date début": "2026-01-01", "Date fin": "2028-12-31" })], CLOSE);
    expect(long.problems.find((p) => p.code === "K9_LONG_PERIOD")?.message).toBe(
      "période de 1096 jours supérieure au seuil de 730 jours",
    );
  });

  it("applique les règles de forçage", () => {
    const tooHigh = validateCca([baseRow({ "CCA forcé": "101" })], CLOSE).problems;
    expect(tooHigh.find((p) => p.code === "K11_FORCE_RANGE")?.message).toBe(
      "CCA forcé (101.00) hors de l'intervalle 0 à HT (100.00)",
    );
    expect(errors([baseRow({ "CCA forcé": "10" })]).has("K11_FORCE_NOTE_MISSING")).toBe(true);
    const justified = validateCca([baseRow({ "CCA forcé": "10", Note: "Ajustement validé" })], CLOSE);
    expect(justified.hasBlocking).toBe(false);
    expect(justified.problems.find((p) => p.code === "K11_FORCE_APPLIED")?.message).toBe(
      "CCA forcé (calculé : 33.42)",
    );
    expect(errors([baseRow({ "CCA forcé": "101" })], { forceEnabled: false }).has("K11_FORCE_RANGE")).toBe(
      false,
    );
    expect(errors([baseRow({ "CCA forcé": "abc" })]).has("K11_FORCE_INVALID")).toBe(true);
  });

  it("signale un doublon exact sur la seconde ligne seulement", () => {
    const duplicates = validateCca([baseRow(), baseRow()], CLOSE).problems.filter(
      (p) => p.code === "K12_DUPLICATE",
    );
    expect(duplicates.map((item) => item.line)).toEqual([2]);
    const same = validateCca([baseRow(), baseRow({ "Montant HT": "100" })], CLOSE);
    expect(codes(same.problems).has("K12_DUPLICATE")).toBe(true);
    expect(
      codes(validateCca([baseRow(), baseRow({ Fournisseur: "AUTRE" })], CLOSE).problems).has("K12_DUPLICATE"),
    ).toBe(false);
  });

  it("compare les colonnes de contrôle", () => {
    const frame = applyCca([baseRow({ "CCA fichier": "1", "Prorata fichier": "0.3342" })], CLOSE);
    const problems = validateCca(frame, CLOSE).problems.filter((p) => p.code === "K14_CONTROL_MISMATCH");
    expect(problems.map((p) => p.message)).toEqual(["écart entre le CCA du fichier et le CCA recalculé"]);
  });

  it("matrice dates facture et comptes", () => {
    const cases: [string | null, string | null][] = [
      ["2026-04-01", null],
      ["FNP", null],
      [null, "K10_INVOICE_MISSING"],
      ["1907-06-23", null],
      ["2026-09-01", null],
      ["illisible", "K10_INVOICE_INVALID"],
    ];
    for (const [invoice, expected] of cases) {
      const found = codes(validateCca([baseRow({ "Date facture": invoice })], CLOSE).problems);
      if (expected) expect(found.has(expected)).toBe(true);
    }
    for (const [account, valid] of [
      ["6168", true],
      ["486", false],
      ["411000", false],
      ["6", false],
    ] as const) {
      expect(validateCca([baseRow({ "N° compte": account })], CLOSE).hasBlocking).toBe(!valid);
    }
  });

  it("ignore les lignes vides", () => {
    expect(validateCca([{ Fournisseur: null, Note: "" }], CLOSE).statuses).toEqual(["vide"]);
  });
});

describe("écriture CCA", () => {
  const journalRow = (changes: Row = {}) =>
    baseRow({ Fournisseur: "  LINKEDIN   SALES NAVIGATOR - DMR  ", "Ligne fichier": "6", ...changes });

  it("produit deux blocs équilibrés", () => {
    const { journal } = prepared([journalRow()]);
    expect(journal.lines).toHaveLength(2);
    const [charge, asset] = journal.lines;
    expect([charge.account, charge.credit, charge.debit]).toEqual(["6168", "33.42", null]);
    expect([asset.account, asset.debit, asset.credit]).toEqual(["486", "33.42", null]);
    expect(charge.lineLabel).toBe("LINKEDIN SALES NAVIGATOR - DMR");
    expect(asset.lineLabel).toBe(charge.lineLabel);
    expect([charge.pieceLabel, charge.journalCode, charge.family, charge.category]).toEqual([
      "CCA 8",
      "SIT",
      "Destination P&L",
      "GAXXX",
    ]);
    expect([asset.family, asset.category]).toEqual([null, null]);
    expect([charge.sourceLine, charge.position]).toEqual([6, 0]);
    expect(checkBalance(journal.lines).balanced).toBe(true);
  });

  it("n'exporte jamais une ligne invalide", () => {
    const frame = [journalRow({ "N° compte": "486" })];
    const validation = validateCca(frame, CLOSE);
    const journal = buildCcaJournal(frame, CLOSE, validation.statuses, validation.hasBlocking);
    expect(journal.lines).toHaveLength(0);
    expect(journal.hasBlocking).toBe(true);
    expect(journal.exportAllowed).toBe(false);
  });

  it("option des CCA nuls", () => {
    const rows = [journalRow({ "Date début": "2026-01-01", "Date fin": "2026-01-31" })];
    expect(prepared(rows).journal.lines).toHaveLength(0);
    const included = prepared(rows, CLOSE, { ignoreZeroCca: false }).journal;
    expect(included.lines).toHaveLength(2);
    expect(included.lines[0].credit).toBe("0.00");
  });

  it("CCA forcé et mois de clôture", () => {
    const forced = prepared([
      journalRow({
        "Date début": "2026-02-01",
        "Date fin": "2026-02-28",
        "CCA forcé": "10",
        Note: "Ajustement validé",
      }),
    ]).journal;
    expect(forced.lines).toHaveLength(2);
    expect(forced.lines[0].credit).toBe("10.00");
    const september = prepared(applyCca([baseRow()], CLOSE), "2026-09-30").journal;
    expect(september.lines[0].date).toBe("2026-09-30");
    expect(september.lines[0].pieceLabel).toBe("CCA 9");
    expect(september.lines[0].credit).toBe("25.21");
  });

  it("compte les lignes source et générées", () => {
    const { journal } = prepared([journalRow({ Commentaire: "interne" })]);
    expect(journal.sourceLineCount).toBe(1);
    expect(journal.lines).toHaveLength(2);
  });
});

describe("import CCA", () => {
  const detect = (content: string, name: string) => detectTable(readCsvText(content, name), CCA_SPEC);

  it("lit un CSV aux colonnes renommées", () => {
    const result = detect(
      "Titre\nDate facture;Tiers;Début;Fin;Compte de charge;HT;Axe analytique;Commentaire\n" +
        "FNP;DEMOCLIENTAZ;01/09/2026;30/09/2026;6168;1 234,56;SUTST-FR-T05;note\n",
      "cca.csv",
    );
    expect(result.status).toBe("pret");
    const { rows } = toCcaRows(result);
    expect(rows[0]["Date facture"]).toBe("FNP");
    expect(rows[0]["N° compte"]).toBe("6168");
    expect(rows[0]["Montant HT"]).toBe("1234.56");
    expect(rows[0].Note).toBe("note");
    expect(rows[0].Source).toBe("Import : cca.csv");
  });

  it("ne reprend pas les colonnes de contrôle comme valeurs", () => {
    const result = detect(
      "Date facture;Fournisseurs;Date début;Date fin;N° compte;Montant HT;Analytique;Nombre de jours;Prorata;CCA;Note\n" +
        "01/01/2026;DEMOCLIENTAZ;01/01/2026;31/12/2026;6168;100;GAXXX;122;0,3342;33,42;\n",
      "controls.csv",
    );
    const imported = toCcaRows(result);
    expect(imported.rows[0]["Jours période"]).toBeUndefined();
    expect(imported.rows[0].CCA).toBeUndefined();
    expect(imported.controls[0].cca).toBe("33,42");
    const reconciliation = reconcileCca(imported.rows, result, CLOSE, imported);
    expect(reconciliation.coherent).toBe(true);
    const wrong = reconcileCca(imported.rows, result, CLOSE, {
      controls: [{ line: 2, cca: "40", prorata: "0,5" }],
      warnings: [],
    });
    expect(wrong.coherent).toBe(false);
    expect(wrong.alerts).toEqual([
      "Ligne 2: CCA du fichier différent du CCA recalculé.",
      "Ligne 2: prorata du fichier différent du prorata recalculé.",
    ]);
  });

  it("refuse un type incompatible et demande confirmation si incertain", () => {
    const pca = detect(
      "Client;N° facture;Montant HT;Code analytique;Date début;Date fin\nBPI;F-1;100;ANA;01/01/2026;31/12/2026\n",
      "pca.csv",
    );
    expect(pca.status).toBe("type_incompatible");
    expect(() => toCcaRows(pca)).toThrow(CcaImportError);
    const uncertain = detect(
      "Date facture;Fournisseur;Date début;Date fin;N° compte;Montant HT;Analytique\n01/01/2026;X;01/01/2026;31/12/2026;6168;100;ANA\n",
      "feuil1.csv",
    );
    expect(uncertain.status).toBe("type_incertain");
    expect(() => toCcaRows(uncertain)).toThrow(CcaImportError);
    expect(toCcaRows(uncertain, { confirmType: true }).rows).toHaveLength(1);
  });

  it("refuse un mapping incomplet", () => {
    const missing = detect(
      "Date facture;Fournisseurs;Date début;Date fin;Montant HT;Analytique\n01/01/2026;X;01/01/2026;31/12/2026;100;ANA\n",
      "missing.csv",
    );
    expect(missing.status).toBe("mapping_incomplet");
    expect(() => toCcaRows(missing)).toThrow(CcaImportError);
    expect(() => readCsvText("", "empty.csv")).toThrow();
  });
});

describe("export CCA", () => {
  it("rouvre les trois feuilles avec totaux et filtres", async () => {
    const rows = [
      baseRow({ "Montant HT": "1128,59", Source: "Manuel" }),
      baseRow({ "Date facture": "FNP", Fournisseur: "B" }),
    ];
    const { frame, validation, journal } = prepared(rows);
    const workbook = await reopen(
      await exportCca({
        computed: frame,
        statuses: validation.statuses,
        journal,
        variant: "both",
        customColumns: [],
        report: { Fichier: "reference.xlsx" },
      }),
    );
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      "CCA_Input",
      "CCA_Ecriture",
      "CCA_Import_Rapport",
    ]);
    const input = workbook.getWorksheet("CCA_Input") as ExcelJS.Worksheet;
    expect(input.rowCount).toBe(rows.length + 2);
    expect(input.autoFilter).toBe("A1:Q3");
    expect(input.getCell("C2").value).toBeInstanceOf(Date);
    expect(input.getCell("A3").value).toBe("FNP");
    expect(input.getCell("F2").value).toBe(1128.59);
    expect(input.getCell("K2").value).toBe(377.23);
    expect(input.getCell("Q2").value).toBe("valide");
    expect(input.getCell("A4").value).toBe("TOTAL CHARGES CONSTATÉES D’AVANCE");
    expect(input.getCell("F4").value).toBe(1228.59);
    const ecriture = workbook.getWorksheet("CCA_Ecriture") as ExcelJS.Worksheet;
    expect(ecriture.rowCount).toBe(journal.lines.length + 3);
    expect(ecriture.autoFilter).toBe("A1:I5");
    expect(ecriture.getCell("F6").value).toBe(410.65);
    expect(ecriture.getCell("G6").value).toBe(410.65);
  });

  it("écrit un texte de type formule comme texte", async () => {
    const rows = applyCca([baseRow({ "Date facture": "FNP", Fournisseur: "=CMD()", Note: "+texte" })], CLOSE);
    const validation = validateCca(rows, CLOSE);
    const journal = buildCcaJournal(rows, CLOSE, validation.statuses, validation.hasBlocking);
    const workbook = await reopen(
      await exportCca({ computed: rows, statuses: validation.statuses, journal, variant: "input" }),
    );
    expect(workbook.getWorksheet("CCA_Input")?.getCell("B2").value).toBe("=CMD()");
  });

  it("refuse l'écriture si des erreurs bloquent", async () => {
    const { frame, validation, journal } = prepared([baseRow({ "N° compte": "486" })]);
    await expect(
      exportCca({ computed: frame, statuses: validation.statuses, journal, variant: "ecriture" }),
    ).rejects.toThrow(CutoffExportError);
    // Les saisies restent exportables, comme dans l'ancienne application.
    await expect(
      exportCca({ computed: frame, statuses: validation.statuses, journal, variant: "input" }),
    ).resolves.toBeDefined();
  });
});

describe("moteur CCA", () => {
  it("expose le contrat commun", () => {
    expect([ccaEngine.code, ccaEngine.domain, ccaEngine.journalCode, ccaEngine.zeroStatusLabel]).toEqual([
      "CCA",
      "achats",
      "SIT",
      "Sans CCA",
    ]);
    const context = { month: "2026-08", closingDate: CLOSE };
    const computed = ccaEngine.compute([baseRow()], context);
    const validation = ccaEngine.validate(computed, context);
    expect(ccaEngine.buildJournal(computed, context, validation).lines).toHaveLength(2);
    expect(ccaEngine.totals(computed).items.map((item) => item.value)).toEqual(["100.00", "33.42", "66.58"]);
  });
});
