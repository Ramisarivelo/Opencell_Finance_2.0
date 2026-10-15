import { describe, expect, it } from "vitest";
import { FakePennylane } from "../../../../scripts/dev-pennylane/api";
import {
  detectPreviousFae,
  faeRowsFromLedger,
  findExistingEntries,
  loadFaeLedgerLines,
} from "./cutoff-ledger";
import { fakeReader } from "./test-support";

describe("contrôle des écritures existantes", () => {
  it("détecte la PCA déjà publiée (convention Opencell et compte 4871)", async () => {
    const result = await findExistingEntries(fakeReader(new FakePennylane()), {
      type: "PCA",
      closingDate: "2026-08-31",
      companyId: "mock-company",
    });
    expect(result.entries).toHaveLength(1);
    const [entry] = result.entries;
    expect(entry).toMatchObject({
      id: "9002",
      date: "2026-08-31",
      label: "Opencell PCA 2026-08",
      pieceNumber: "OPENCELL-PCA-2026-08",
      amount: "4200.00",
      journalCode: "SIT",
    });
    expect(entry.matchedBy).toEqual(expect.arrayContaining(["opencell", "compte"]));
    expect(entry.url).toContain("mock-company");
    expect(entry.url).toContain("9002");
  });

  it("ne confond pas PCA et FAE d'une même fin de mois", async () => {
    const reader = fakeReader(new FakePennylane());
    const pca = await findExistingEntries(reader, { type: "PCA", closingDate: "2026-08-31" });
    const fae = await findExistingEntries(reader, { type: "FAE", closingDate: "2026-08-31" });
    expect(pca.entries.map((e) => e.id)).toEqual(["9002"]);
    expect(fae.entries.map((e) => e.id)).toEqual(["9001"]);
  });

  it("ne trouve rien pour une clôture libre", async () => {
    const reader = fakeReader(new FakePennylane());
    for (const type of ["PCA", "FAE"] as const) {
      const result = await findExistingEntries(reader, { type, closingDate: "2026-09-30" });
      expect(result.entries).toEqual([]);
    }
  });

  it("reconnaît une écriture saisie à la main par son libellé", async () => {
    const api = new FakePennylane();
    api.handle(
      "POST",
      "/ledger_entries",
      {},
      {
        date: "2026-10-31",
        journal_id: 1,
        label: "PCA octobre régularisation",
        piece_number: "MAN-1",
        ledger_entry_lines: [
          { ledger_account_id: 10, debit: "10.00", credit: "0.00", label: "x" },
          { ledger_account_id: 15, debit: "0.00", credit: "10.00", label: "x" },
        ],
      },
    );
    const result = await findExistingEntries(fakeReader(api), { type: "PCA", closingDate: "2026-10-31" });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].matchedBy).toEqual(["libelle"]);
  });
});

describe("dernière FAE du grand livre", () => {
  it("retient la fin de mois la plus récente avant la clôture", async () => {
    const reader = fakeReader(new FakePennylane());
    expect(await detectPreviousFae(reader, "2026-09")).toMatchObject({
      month: "2026-08",
      date: "2026-08-31",
    });
    expect(await detectPreviousFae(reader, "2026-08")).toMatchObject({
      month: "2026-07",
      date: "2026-07-31",
    });
  });

  it("saute les mois sans FAE et s'arrête à la fenêtre de recherche", async () => {
    const reader = fakeReader(new FakePennylane());
    expect((await detectPreviousFae(reader, "2026-12")).month).toBe("2026-08");
    const none = await detectPreviousFae(reader, "2026-07", 6);
    expect(none).toMatchObject({ month: null, date: null, probed: 6 });
  });
});

describe("grille FAE de départ depuis le grand livre", () => {
  it("reprend client, période, analytique et taux de TVA de l'écriture", async () => {
    const { lines } = await loadFaeLedgerLines(fakeReader(new FakePennylane()), "2026-08-31");
    expect(lines).toHaveLength(8);
    const { rows, issues } = faeRowsFromLedger(lines);
    expect(rows).toHaveLength(3);
    expect(issues).toEqual([]);
    const byClient = Object.fromEntries(rows.map((r) => [r.Client, r]));
    expect(byClient["ACME SAS"]).toMatchObject({
      "Montant HT": "1000.00",
      "Code analytique": "SUTST-FR-T20",
      "TVA %": "0.2",
      "Date début": "2026-09-01",
      "Date fin": "2026-09-30",
      "N° compte": "706",
    });
    expect(byClient["Initech SARL"]).toMatchObject({ "TVA %": "0", "Date début": "2026-09-15" });
    expect(String(byClient["Globex France"].Source)).toMatch(/^Pennylane 2026-08-31 \/ ligne /);
  });

  it("signale un libellé sans client lisible au lieu de l'inventer", () => {
    const { rows, issues } = faeRowsFromLedger([
      {
        lineId: "1",
        entryId: "e",
        date: "2026-08-31",
        account: "706",
        label: "Libellé libre",
        debit: "0.00",
        credit: "50.00",
        categories: [],
      },
    ]);
    expect(rows[0].Client).toBeNull();
    expect(rows[0]["Code analytique"]).toBeNull();
    expect(issues.join(" ")).toContain("saisie obligatoire");
  });
});
