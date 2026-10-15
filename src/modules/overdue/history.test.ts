import { describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { extractOverdue } from "./extraction";
import {
  deleteHistory,
  HistoryConflict,
  loadCorrections,
  loadHistory,
  loadRevisions,
  saveCorrections,
} from "./history";
import { reconcile } from "./reconciliation";
import { allDates, FakePennylane, snapshot, TODAY } from "./test-fixtures";
import type { OverdueSnapshot } from "./types";
import { saveOrigins } from "./worklist";

// Port de legacy/tests/test_overdue_history.py et test_overdue_delete.py.

const withCompany = (s: OverdueSnapshot, companyId: string) => ({ ...s, companyId });

describe("historique des dates attendues", () => {
  it("enregistrement explicite, persistant, idempotent et par facture", async () => {
    const db = await createTestDb();
    const s = await snapshot();
    const original = s.rows;
    const edited = allDates(original, "2028-01-01");
    expect(await loadHistory(db, "1")).toEqual([]);
    const base = { original, snapshot: s, baseline: original, expectedRevisions: {} };
    expect((await saveCorrections(db, { ...base, edited: original })).saved).toBe(0);
    expect((await saveCorrections(db, { ...base, edited })).saved).toBe(1); // Deux lignes, une facture.
    expect((await saveCorrections(db, { ...base, edited })).saved).toBe(0);
    const journal = await loadHistory(db, "1");
    expect(journal).toHaveLength(1);
    expect(journal[0]).toMatchObject({ newDate: "2028-01-01", actor: null, origin: "manual" });
    expect(await loadHistory(db, "2")).toEqual([]);
    // Une nouvelle extraction non restaurée ne doit pas effacer la correction.
    const revisions = await loadRevisions(db, "1");
    expect(
      (await saveCorrections(db, { ...base, edited: original, expectedRevisions: revisions })).saved,
    ).toBe(0);
    expect((await loadCorrections(db, "1"))[0].expectedDate).toBe("2028-01-01");
    expect((await saveCorrections(db, { ...base, edited, snapshot: withCompany(s, "2") })).saved).toBe(1);
    expect(await loadHistory(db, "1")).toHaveLength(1);
    expect(await loadHistory(db, "2")).toHaveLength(1);
  });

  it("conflit de révision : le lot entier est annulé", async () => {
    const db = await createTestDb();
    const client = new FakePennylane();
    client.invoices.push({ ...structuredClone(client.invoices[0]), id: 2 });
    const s = await extractOverdue(client, TODAY);
    const original = s.rows;
    const changed = original.map((r) => (r.invoiceId === "2" ? { ...r, expectedDate: "2027-01-01" } : r));
    await saveCorrections(db, {
      original,
      edited: changed,
      snapshot: s,
      baseline: original,
      expectedRevisions: {},
    });
    await expect(
      saveCorrections(db, {
        original,
        edited: allDates(original, "2028-01-01"),
        snapshot: s,
        baseline: original,
        expectedRevisions: {},
      }),
    ).rejects.toBeInstanceOf(HistoryConflict);
    expect(await loadHistory(db, "1")).toHaveLength(1);
    expect((await loadCorrections(db, "1")).map((c) => c.invoiceId)).toEqual(["2"]);
  });

  it("règle tracée et retour à une date antérieure", async () => {
    const db = await createTestDb();
    const s = await snapshot();
    const original = s.rows;
    const edited = allDates(original, "2026-10-30");
    await saveCorrections(db, {
      original,
      edited,
      snapshot: s,
      baseline: original,
      expectedRevisions: {},
      origins: { "1": ["rule", 90] },
      actor: "a@opencell.com",
    });
    const first = await loadHistory(db, "1");
    expect(first[0]).toMatchObject({ ruleDays: 90, actor: "a@opencell.com", origin: "rule" });
    await saveCorrections(db, {
      original,
      edited: original,
      snapshot: s,
      baseline: edited,
      expectedRevisions: { "1": 1 },
    });
    const journal = await loadHistory(db, "1");
    expect(journal).toHaveLength(2);
    expect(journal[0].previousDate).toBe("2026-10-30");
  });

  it("la date par défaut peut être validée une seule fois", async () => {
    const db = await createTestDb();
    const s = await snapshot();
    const original = s.rows;
    const base = { original, snapshot: s, baseline: original, confirmUnregistered: true };
    const result = await saveCorrections(db, {
      ...base,
      edited: original,
      expectedRevisions: {},
      origins: { "1": ["rule", 60] },
    });
    expect(result.saved).toBe(1);
    const [entry] = await loadHistory(db, "1");
    expect(entry.ruleDays).toBe(60);
    expect(entry.previousDate).toBe(entry.newDate);
    expect(
      (await saveCorrections(db, { ...base, edited: original, expectedRevisions: result.revisions })).saved,
    ).toBe(0);
    // Une session ancienne ne doit pas écraser une modification concurrente.
    await saveCorrections(db, {
      original,
      edited: allDates(original, "2028-01-01"),
      snapshot: s,
      baseline: original,
      expectedRevisions: result.revisions,
    });
    await expect(
      saveCorrections(db, { ...base, edited: original, expectedRevisions: {} }),
    ).rejects.toBeInstanceOf(HistoryConflict);
    expect(await loadHistory(db, "1")).toHaveLength(2);
  });

  it("origine par défaut : règle 60 jours si la date n'a pas bougé, sinon saisie manuelle", async () => {
    const s = await snapshot();
    expect(saveOrigins(s.rows, s.rows, {}, {})).toEqual({ "1": ["rule", 60] });
    expect(saveOrigins(allDates(s.rows, "2028-01-01"), s.rows, {}, {})).toEqual({ "1": ["manual", null] });
    expect(saveOrigins(s.rows, s.rows, { "1": 1 }, {})).toEqual({});
  });

  it("refuse des dates incohérentes", async () => {
    const db = await createTestDb();
    const s = await snapshot();
    const before = s.rows.map((r) => ({ ...r, expectedDate: "2026-01-01" }));
    await expect(
      saveCorrections(db, {
        original: s.rows,
        edited: before,
        snapshot: s,
        baseline: s.rows,
        expectedRevisions: {},
      }),
    ).rejects.toThrow(/antérieure/);
  });
});

describe("suppression d'historique", () => {
  async function seed() {
    const db = await createTestDb();
    const s = await snapshot();
    const changed = allDates(s.rows, "2028-01-01");
    for (const company of ["1", "2"]) {
      await saveCorrections(db, {
        original: s.rows,
        edited: changed,
        snapshot: withCompany(s, company),
        baseline: s.rows,
        expectedRevisions: {},
      });
    }
    return { db, s };
  }

  it("périmètre, conflit et recréation", async () => {
    const { db, s } = await seed();
    await expect(deleteHistory(db, "1", { "1": 2 })).rejects.toBeInstanceOf(HistoryConflict);
    expect(await loadHistory(db, "1")).toHaveLength(1);
    expect(await deleteHistory(db, "1", { "1": 1 })).toBe(1);
    expect(await loadHistory(db, "1")).toEqual([]);
    expect(await loadCorrections(db, "1")).toEqual([]);
    expect(await loadHistory(db, "2")).toHaveLength(1);
    const changed = allDates(s.rows, "2029-01-01");
    await expect(
      saveCorrections(db, {
        original: s.rows,
        edited: changed,
        snapshot: s,
        baseline: s.rows,
        expectedRevisions: { "1": 1 },
      }),
    ).rejects.toBeInstanceOf(HistoryConflict);
    expect(
      (
        await saveCorrections(db, {
          original: s.rows,
          edited: changed,
          snapshot: s,
          baseline: s.rows,
          expectedRevisions: {},
        })
      ).saved,
    ).toBe(1);
  });

  it("refuse des identifiants invalides et ignore une sélection vide", async () => {
    const { db } = await seed();
    await expect(deleteHistory(db, "x", { "1": 1 })).rejects.toThrow(/invalides/);
    expect(await deleteHistory(db, "1", {})).toBe(0);
  });
});

describe("rapprochement après enregistrement", () => {
  async function saved() {
    const db = await createTestDb();
    const client = new FakePennylane();
    Object.assign(client.invoices[0], { date: "2025-01-01", deadline: "2025-02-01" });
    const source = await extractOverdue(client, TODAY);
    await saveCorrections(db, {
      original: source.rows,
      edited: allDates(source.rows, "2028-01-01"),
      snapshot: source,
      baseline: source.rows,
      expectedRevisions: {},
    });
    return { db, client };
  }

  it("des extractions répétées restaurent 2028 sans nouvelle entrée de journal", async () => {
    const { db, client } = await saved();
    for (let i = 0; i < 3; i++) {
      const source = await extractOverdue(client, "2027-01-01");
      const { frame, report, revisions } = reconcile(source, await loadCorrections(db, "1"));
      expect(frame.map((r) => r.expectedDate)).toEqual(["2028-01-01", "2028-01-01"]);
      expect(report[0].status).toBe("Déjà traitée");
      expect(
        (
          await saveCorrections(db, {
            original: source.rows,
            edited: frame,
            snapshot: source,
            baseline: frame,
            expectedRevisions: revisions,
          })
        ).saved,
      ).toBe(0);
      expect(await loadHistory(db, "1")).toHaveLength(1);
      const other = withCompany(source, "2");
      expect(reconcile(other, await loadCorrections(db, "1")).frame.map((r) => r.expectedDate)).toEqual(
        source.rows.map((r) => r.expectedDate),
      );
    }
  });

  it("échéance, lignes et solde modifiés : date conservée, facture à vérifier", async () => {
    const { db, client } = await saved();
    Object.assign(client.invoices[0], { deadline: "2025-03-01", remaining_amount_with_tax: "25" });
    client.lines.push({ id: 12, currency_amount: "0", currency_tax: "0" });
    const source = await extractOverdue(client, TODAY);
    const { frame, report } = reconcile(source, await loadCorrections(db, "1"));
    expect(frame.map((r) => r.expectedDate)).toEqual(["2028-01-01", "2028-01-01", "2028-01-01"]);
    expect(report[0].status).toBe("À vérifier");
    expect(report[0].reason).toContain("Solde restant diminué");
    expect(source.balances.map((b) => b.remaining)).toEqual(["25"]);
  });

  it("distingue payée confirmée et absente", async () => {
    const { db, client } = await saved();
    const corrections = await loadCorrections(db, "1");
    for (const [change, expected] of [
      [{ paid: true, remaining_amount_with_tax: "0" }, "Payée confirmée"],
      [{ paid: true, remaining_amount_with_tax: "50" }, "Absente / à vérifier"],
    ] as const) {
      Object.assign(client.invoices[0], change);
      const { frame, report } = reconcile(await extractOverdue(client, TODAY), corrections);
      expect(frame).toEqual([]);
      expect(report[0].status).toBe(expected);
    }
    client.invoices = [];
    const source = await extractOverdue(client, TODAY);
    expect(reconcile(source, corrections).report[0].status).toBe("Absente / à vérifier");
    expect(() => reconcile({ ...source, complete: false }, corrections)).toThrow(/complète/);
    expect(await loadHistory(db, "1")).toHaveLength(1);
  });

  it("nouvelle facture et prévision dépassée", async () => {
    const { db, client } = await saved();
    client.invoices.push({ ...structuredClone(client.invoices[0]), id: 2 });
    const source = await extractOverdue(client, "2029-01-01");
    const { frame, report } = reconcile(source, await loadCorrections(db, "1"));
    expect(report.map((r) => r.status)).toEqual(["Déjà traitée", "Nouvelle / non traitée"]);
    expect(report[0].expired).toBe(true);
    expect(frame.filter((r) => r.invoiceId === "1").every((r) => r.expectedDate === "2028-01-01")).toBe(true);
  });

  it("nouvelle date de facture : correction exigée sans effacer l'historique", async () => {
    const { db, client } = await saved();
    Object.assign(client.invoices[0], { date: "2028-02-01", deadline: "2028-03-01" });
    const source = await extractOverdue(client, "2029-01-01");
    const { frame, report, revisions } = reconcile(source, await loadCorrections(db, "1"));
    expect(report[0].reason).toContain("antérieure");
    const edited = allDates(frame, "2029-02-01");
    expect(
      (
        await saveCorrections(db, {
          original: source.rows,
          edited,
          snapshot: source,
          baseline: frame,
          expectedRevisions: revisions,
        })
      ).saved,
    ).toBe(1);
    expect((await loadHistory(db, "1"))[0].previousDate).toBe("2028-01-01");
  });
});
