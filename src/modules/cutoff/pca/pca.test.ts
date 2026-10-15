import { describe, expect, it } from "vitest";
import { checkBalance } from "../core/journal";
import { fixtureRows } from "../core/test-fixtures";
import type { Row } from "../core/types";
import { applyPca, computePcaRow, computePcaTotals, elapsedDays, periodDays } from "./calc";
import { buildPcaJournal } from "./journal";
import { validatePca } from "./validation";

// Port de legacy/tests/test_cutoff_pca.py, test_cutoff_pca_journal.py et test_cutoff_pca_validation.py.
const CUTOFF = "2026-08-31";

function row(amount: string | null, start: string, end: string): Row {
  return { Client: "Test", "Montant HT": amount, "Date début": start, "Date fin": end };
}

describe("calcul PCA", () => {
  it("compte les jours de période et écoulés", () => {
    expect(periodDays("2025-12-01", "2026-11-30")).toBe(365);
    expect(elapsedDays("2025-12-01", "2026-11-30", CUTOFF)).toBe(274);
    expect(elapsedDays("2026-09-13", "2027-02-28", CUTOFF)).toBe(0);
    expect(elapsedDays("2026-02-01", "2026-07-31", CUTOFF)).toBe(181);
    expect(elapsedDays(CUTOFF, "2026-09-30", CUTOFF)).toBe(1);
    expect(elapsedDays("2026-08-01", CUTOFF, CUTOFF)).toBe(31);
    expect(periodDays("2028-02-01", "2028-02-29")).toBe(29);
  });

  it("reproduit les lignes de référence au centime", () => {
    const bab = computePcaRow(row("127200", "2025-12-01", "2026-11-30"), CUTOFF);
    expect(bab.jours).toBe(365);
    expect(bab.ecoules).toBe(274);
    expect(bab.prorata?.toFixed(4)).toBe("0.7507");
    expect(bab.caPl?.toFixed(2)).toBe("95487.12");
    expect(bab.pcaBilan?.toFixed(2)).toBe("31712.88");
    const future = computePcaRow(row("41517", "2026-09-13", "2027-02-28"), CUTOFF);
    expect([future.caPl?.toFixed(2), future.pcaBilan?.toFixed(2)]).toEqual(["0.00", "41517.00"]);
    const ended = computePcaRow(row("20000", "2026-02-01", "2026-07-31"), CUTOFF);
    expect([ended.ecoules, ended.caPl?.toFixed(2), ended.pcaBilan?.toFixed(2)]).toEqual([
      181,
      "20000.00",
      "0.00",
    ]);
    const met = computePcaRow(row("27625", "2026-07-01", "2027-06-30"), CUTOFF);
    expect([met.caPl?.toFixed(2), met.pcaBilan?.toFixed(2)]).toEqual(["4692.47", "22932.53"]);
  });

  it("rend des valeurs nulles pour une ligne invalide", () => {
    expect(computePcaRow(row("100", "2026-09-01", "2026-08-01"), CUTOFF).caPl).toBeNull();
    expect(computePcaRow(row(null, "2026-01-01", "2026-01-02"), CUTOFF)).toEqual({
      jours: null,
      ecoules: null,
      prorata: null,
      caPl: null,
      pcaBilan: null,
    });
    expect(computePcaRow({ "Montant HT": "100" }, CUTOFF).pcaBilan).toBeNull();
  });

  it("est idempotent et conserve les colonnes personnalisées", () => {
    const source = [
      { ...row("127200", "2025-12-01", "2026-11-30"), Commentaire: "x" },
      { ...row("0", "2026-07-12", "2027-07-11"), Commentaire: "y" },
    ];
    const once = applyPca(source, CUTOFF);
    expect(applyPca(once, CUTOFF)).toEqual(once);
    expect(once.map((item) => item.Commentaire)).toEqual(["x", "y"]);
    expect(once[0]["CA P/L"]).toBe("95487.12");
  });

  it("totalise et contrôle la cohérence", () => {
    const totals = computePcaTotals(
      applyPca([row("127200", "2025-12-01", "2026-11-30"), row("27625", "2026-07-01", "2027-06-30")], CUTOFF),
    );
    expect(totals).toEqual({
      totalHt: "154825.00",
      totalCa: "100179.59",
      totalPca: "54645.41",
      coherent: true,
    });
  });

  it("recalcule à un changement de clôture", () => {
    expect(computePcaRow(row("127200", "2025-12-01", "2026-11-30"), "2026-09-30").ecoules).toBe(304);
  });
});

describe("validation PCA", () => {
  const valid = (changes: Row = {}): Row => ({
    Client: "DEMOCLIENTAD",
    "N° facture": "F-202608-1",
    "Montant HT": "100",
    "Code analytique": "SUTST-FR-T07",
    "Date début": "2026-07-01",
    "Date fin": "2026-12-31",
    Compte: "706",
    ...changes,
  });
  const codes = (items: { code: string }[]) => new Set(items.map((item) => item.code));

  it("valide le jeu d'essai d'août 2026", () => {
    const frame = applyPca(fixtureRows("pca_aout_2026.csv"), CUTOFF);
    const result = validatePca(frame, CUTOFF);
    expect(result.hasBlocking).toBe(false);
    const warnings = result.problems.filter((item) => item.severity === "avertissement");
    expect(warnings).toHaveLength(5);
    const counts = result.statuses.reduce<Record<string, number>>((acc, status) => {
      acc[status] = (acc[status] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({ valide: 22, valide_avertissement: 3, sans_pca: 2 });
    expect(codes(warnings)).toEqual(
      new Set(["P3_AMOUNT_ZERO", "P8_INVOICE_MISSING", "P8_INVOICE_MULTIPLE", "P11_INVOICE_SHARED"]),
    );
    expect(computePcaTotals(frame).totalPca).toBe("966719.05");
  });

  it("applique les règles bloquantes", () => {
    const cases: [string, Row][] = [
      ["P1_CLIENT_MISSING", { Client: "" }],
      ["P2_AMOUNT_INVALID", { "Montant HT": "abc" }],
      ["P5_ACCOUNT_INVALID", { Compte: "601" }],
      ["P6_DATE_INVALID", { "Date fin": null }],
      ["P7_PERIOD_REVERSED", { "Date début": "2026-12-01", "Date fin": "2026-01-01" }],
    ];
    for (const [code, changes] of cases) {
      const result = validatePca([valid(changes)], CUTOFF);
      expect(result.hasBlocking, code).toBe(true);
      expect(codes(result.problems.filter((item) => item.severity === "bloquant")).has(code)).toBe(true);
      expect(result.statuses[0]).toBe("invalide");
    }
  });

  it("signale avertissements et informations", () => {
    const result = validatePca([valid({ "Montant HT": "0", "N° facture": "" })], CUTOFF);
    expect(result.hasBlocking).toBe(false);
    expect(result.statuses[0]).toBe("sans_pca");
    expect(codes(result.problems.filter((item) => item.severity === "avertissement"))).toEqual(
      new Set(["P3_AMOUNT_ZERO", "P8_INVOICE_MISSING"]),
    );
    expect(codes(validatePca([valid({ "Date fin": "2026-08-01" })], CUTOFF).problems).has("P9_NO_PCA")).toBe(
      true,
    );
    expect(
      codes(validatePca([valid({ "Date début": "2026-09-01" })], CUTOFF).problems).has("P10_PCA_FULL"),
    ).toBe(true);
  });

  it("accepte FAE et signale les numéros multiples ou partagés", () => {
    expect(validatePca([valid({ "N° facture": "FAE" })], CUTOFF).problems).toEqual([]);
    expect(
      codes(validatePca([valid({ "N° facture": "F-202608-1 + F-202608-1" })], CUTOFF).problems).has(
        "P8_INVOICE_MULTIPLE",
      ),
    ).toBe(true);
    const shared = validatePca([valid({ Client: "DEMOCLIENTAD" }), valid({ Client: "AUTRE" })], CUTOFF);
    expect(
      shared.problems.filter((item) => item.code === "P11_INVOICE_SHARED").map((item) => item.line),
    ).toEqual([1, 2]);
  });

  it("bloque seulement le second doublon exact", () => {
    const result = validatePca([valid(), valid()], CUTOFF);
    expect(result.problems.filter((item) => item.code === "P13_DUPLICATE").map((item) => item.line)).toEqual([
      2,
    ]);
    expect(result.statuses).toEqual(["valide", "invalide"]);
  });

  it("contrôle optionnellement le mois du numéro et la colonne Contrôle", () => {
    const after = valid({ "N° facture": "F-202609-1" });
    expect(validatePca([after], CUTOFF).problems).toEqual([]);
    expect(
      codes(validatePca([after], CUTOFF, { checkInvoiceMonth: true }).problems).has(
        "P12_INVOICE_AFTER_CUTOFF",
      ),
    ).toBe(true);
    const control = applyPca([valid({ Contrôle: "999" })], CUTOFF);
    expect(codes(validatePca(control, CUTOFF).problems).has("P15_CONTROL_MISMATCH")).toBe(true);
  });

  it("ignore les lignes vides", () => {
    const result = validatePca([{}, valid()], CUTOFF);
    expect(result.statuses).toEqual(["vide", "valide"]);
    expect(result.problems.some((item) => item.line === 1)).toBe(false);
  });
});

describe("écriture PCA", () => {
  const frame = applyPca(fixtureRows("pca_aout_2026.csv"), CUTOFF);
  const validation = validatePca(frame, CUTOFF);
  const build = (rows = frame, closing = CUTOFF, result = validation, config = {}) =>
    buildPcaJournal(rows, closing, result.statuses, result.hasBlocking, config);

  it("produit deux blocs équilibrés au centime", () => {
    const journal = build();
    expect(journal.lines).toHaveLength(50);
    expect(new Set(journal.lines.slice(0, 25).map((line) => line.account))).toEqual(new Set(["706", "7069"]));
    expect(new Set(journal.lines.slice(25).map((line) => line.account))).toEqual(new Set(["4871"]));
    const first = journal.lines[0];
    expect(first).toMatchObject({
      account: "706",
      debit: "31712.88",
      category: "SUTST-FR-T05",
      lineLabel: "DEMOCLI F-202512-9006",
      pieceLabel: "PCA 8",
      date: CUTOFF,
      journalCode: "SIT",
      family: "Destination P&L",
    });
    expect(checkBalance(journal.lines)).toEqual({
      totalDebit: "966719.05",
      totalCredit: "966719.05",
      difference: "0.00",
      balanced: true,
    });
    expect(journal.exportAllowed).toBe(true);
  });

  it("reprend les lignes particulières du classeur", () => {
    const journal = build();
    const bySource = (line: number) => journal.lines.find((item) => item.sourceLine === line);
    expect([bySource(3)?.account, bySource(3)?.debit]).toEqual(["7069", "37646.58"]);
    expect(bySource(5)?.debit).toBe("41517.00");
    expect(bySource(27)?.debit).toBe("22932.53");
    expect(bySource(14)).toBeUndefined();
    expect(bySource(26)).toBeUndefined();
    expect(bySource(9)?.lineLabel).toBe("DEMOCLI F-202607-9018");
  });

  it("gère le format Excel historique et le changement de clôture", () => {
    expect(build(frame, CUTOFF, validation, { formatExcel: true }).lines[0].lineLabel).toBe(
      "DEMOCLI 2512-9006",
    );
    const septemberRows = applyPca(frame, "2026-09-30");
    const september = build(frame, "2026-09-30", validatePca(septemberRows, "2026-09-30"));
    expect(new Set(september.lines.map((line) => line.date))).toEqual(new Set(["2026-09-30"]));
    expect(new Set(september.lines.map((line) => line.pieceLabel))).toEqual(new Set(["PCA 9"]));
  });

  it("conserve les PCA nuls sur option et bloque une ligne invalide", () => {
    expect(build(frame, CUTOFF, validation, { ignoreZeroPca: false }).lines).toHaveLength(54);
    const invalid = frame.map((item, index) => (index === 0 ? { ...item, Compte: "601" } : item));
    const result = validatePca(invalid, CUTOFF);
    const journal = build(invalid, CUTOFF, result);
    expect(journal.hasBlocking).toBe(true);
    expect(journal.exportAllowed).toBe(false);
    expect(journal.lines.some((line) => line.sourceLine === 1)).toBe(false);
  });
});
