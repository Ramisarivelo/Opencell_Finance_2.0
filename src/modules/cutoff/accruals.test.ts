import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { addDays } from "@/lib/core/dates";
import { faeAccrual } from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import { faeRowsFromLedger, loadFaeLedgerLines } from "@/lib/integrations/pennylane/cutoff-ledger";
import { fakeReader } from "@/lib/integrations/pennylane/test-support";
import { FakePennylane } from "../../../scripts/dev-pennylane/api";
import { accrualInsertRows, activeFaeValidation, buildPowerBiAccruals, replaceFaeAccruals } from "./accruals";
import type { Row } from "./core/types";

function fact(partial: Partial<FactRevenueLine>): FactRevenueLine {
  return {
    invoiceId: "I1",
    invoiceLineId: "L1",
    endCustomer: null,
    billableCustomer: null,
    shortCode: null,
    longCode: null,
    project: null,
    revenueCategory: null,
    revenueSubCategory: null,
    vatRate: "0.2",
    invoiceDate: "2026-01-15",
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
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: null,
    source: null,
    period: null,
    ...partial,
  };
}

const FACTS: FactRevenueLine[] = [
  fact({
    invoiceId: "I1",
    endCustomer: "ACME SAS",
    billableCustomer: "ACME Holding",
    longCode: "SUTST-FR-T20",
    shortCode: "T20",
    project: "Projet Alpha",
    revenueCategory: "Licensing",
    revenueSubCategory: "Recurring",
  }),
  fact({ invoiceId: "I0", endCustomer: "Globex France", billableCustomer: "Globex Group", vatRate: "0.2" }),
  // Paiements : ACME 45 j et 75 j, Initech 10 j, Globex 364 j (Legacy inclus).
  fact({
    invoiceId: "P1",
    endCustomer: "ACME SAS",
    invoiceDate: "2026-01-10",
    datePaid: "2026-02-24",
    paymentStatus: "Paid",
    source: "Pennylane",
  }),
  fact({
    invoiceId: "P2",
    endCustomer: "ACME SAS",
    invoiceDate: "2026-02-01",
    datePaid: "2026-04-17",
    paymentStatus: "Paid",
    source: "Pennylane",
  }),
  fact({
    invoiceId: "P3",
    endCustomer: "Initech",
    invoiceDate: "2026-03-01",
    datePaid: "2026-03-11",
    paymentStatus: "Paid",
    source: "Pennylane",
  }),
  fact({
    invoiceId: "P4",
    endCustomer: "Globex France",
    invoiceDate: "2025-01-01",
    datePaid: "2025-12-31",
    paymentStatus: "Paid",
    source: "Legacy",
  }),
];

const MONTH = "2026-09";
const CLOSING = "2026-09-30";

const ROWS: Row[] = [
  {
    Client: "ACME SAS",
    "Libellé facture": "Licence Cloud",
    "Montant HT": "1000.00",
    "Code analytique": "SUTST-FR-T20",
    "TVA %": "0.2000",
    "N° compte": "706",
    "Date début": "2026-09-01",
    "Date fin": "2026-10-31",
    Source: "Pennylane 2026-09-30 / ligne 90011",
  },
  {
    Client: "Globex France",
    "Libellé facture": "Support",
    "Montant HT": "500.00",
    "Code analytique": "OCSUP-FR-A02",
    "TVA %": "0",
    "N° compte": "706",
    Source: "Pennylane 2026-09-30 / ligne 90012",
  },
];

describe("accruals FAE pour Power BI", () => {
  it("part des accruals Pennylane : médiane globale signalée si l'historique client est insuffisant", () => {
    const accruals = buildPowerBiAccruals({ month: MONTH, rows: ROWS, facts: FACTS, today: "2026-10-19" });
    expect(accruals).toHaveLength(2);
    expect(accruals[0]).toMatchObject({
      key: "Pennylane 2026-09-30 / ligne 90011",
      endCustomer: "ACME SAS",
      billableCustomer: "ACME Holding",
      longCode: "SUTST-FR-T20",
      project: "Projet Alpha",
      revenueCategory: "Licensing",
      baseAmountExVat: "1000.00",
      amountVat: "200.00",
      amountIncVat: "1200.00",
      delayDays: 60,
      invoiceDate: "2026-10-31",
      datePaymentExpected: "2026-12-30",
      flags: ["delayGlobal"],
    });
    // Globex a moins de cinq paiements et aucune catégorie qualifiée : médiane globale, signalée.
    // Médiane globale des quatre factures distinctes : (45 + 75) / 2 = 60 j.
    expect(accruals[1]).toMatchObject({
      billableCustomer: "Globex Group",
      amountVat: "0.00",
      amountIncVat: "500.00",
      delayDays: 60,
      datePaymentExpected: "2026-12-30",
      flags: ["delayGlobal"],
    });
  });

  it("applique les médianes client puis catégorie sur les factures uniques Pennylane et Legacy", () => {
    const datedPayments = (client: string, days: number[], source = "Pennylane") =>
      days.map((delay, index) => {
        const invoiceDate = "2025-01-01";
        const datePaid = addDays(invoiceDate, delay);
        return fact({
          invoiceId: `${client}-${index}`,
          invoiceLineId: "1",
          endCustomer: client,
          longCode: "SUCLI-FR-XXX",
          revenueCategory: "Licensing",
          invoiceDate,
          datePaid,
          paymentStatus: "Paid",
          source,
        });
      });
    const payments = [
      ...datedPayments("ACME SAS", [10, 20, 30, 40]),
      ...datedPayments("Autre", [100, 110, 120, 130, 140], "Legacy"),
      fact({
        ...datedPayments("Autre", [100], "Legacy")[0],
        invoiceLineId: "2",
      }),
    ];
    const result = buildPowerBiAccruals({
      month: MONTH,
      rows: [ROWS[0]],
      facts: [...FACTS.slice(0, 2), ...payments],
      today: "2026-10-19",
    });
    expect(result[0]).toMatchObject({
      delayDays: 100,
      datePaymentExpected: "2027-02-08",
      flags: [],
    });
  });

  it("accepte une date de facturation par défaut et des saisies par ligne", () => {
    const accruals = buildPowerBiAccruals({
      month: MONTH,
      rows: ROWS,
      facts: FACTS,
      invoiceDate: "2026-11-15",
      overrides: {
        "Pennylane 2026-09-30 / ligne 90011": { invoiceDate: "2026-10-15" },
        "Pennylane 2026-09-30 / ligne 90012": { datePaymentExpected: null },
      },
      today: "2026-10-19",
    });
    expect(accruals[0]).toMatchObject({ invoiceDate: "2026-10-15", datePaymentExpected: "2026-12-14" });
    expect(accruals[1]).toMatchObject({ invoiceDate: "2026-11-15", datePaymentExpected: null });
  });

  it("sans historique de paiement ni Fact_Revenue, génère quand même les lignes (dates à compléter)", () => {
    const accruals = buildPowerBiAccruals({ month: MONTH, rows: ROWS, facts: [], today: "2026-10-19" });
    expect(accruals).toHaveLength(2);
    expect(accruals[0]).toMatchObject({
      billableCustomer: null,
      delayDays: null,
      invoiceDate: "2026-10-31",
      datePaymentExpected: null,
      flags: ["noFactMatch", "delayMissing"],
    });
  });

  it("depuis le grand livre, même quand l'écriture FAE existe déjà : totaux identiques à Pennylane", async () => {
    // Le faux Pennylane porte une FAE publiée au 31/08/2026 (clôture bloquée pour l'écriture).
    const { lines } = await loadFaeLedgerLines(fakeReader(new FakePennylane()), "2026-08-31");
    const { rows } = faeRowsFromLedger(lines);
    const accruals = buildPowerBiAccruals({ month: "2026-08", rows, facts: FACTS, today: "2026-10-19" });
    expect(accruals).toHaveLength(rows.length);
    expect(accruals.every((a) => a.invoiceDate === "2026-09-30")).toBe(true);
    const ledger = (account: string, side: "debit" | "credit") =>
      lines
        .filter((line) => line.account === account)
        .reduce((total, line) => total + Math.round(Number(line[side]) * 100), 0);
    const sum = (pick: (a: (typeof accruals)[number]) => string) =>
      accruals.reduce((total, a) => total + Math.round(Number(pick(a)) * 100), 0);
    expect(sum((a) => a.baseAmountExVat)).toBe(ledger("706", "credit"));
    expect(sum((a) => a.amountVat)).toBe(ledger("44587", "credit"));
    expect(sum((a) => a.amountIncVat)).toBe(ledger("4181", "debit"));
    const acme = accruals.find((a) => a.endCustomer === "ACME SAS");
    expect(acme).toMatchObject({ delayDays: 60, datePaymentExpected: "2026-11-29" });
  });

  it("transforme les accruals en lignes de la table, avec les dates de facturation et de paiement", () => {
    const rows = accrualInsertRows(
      MONTH,
      buildPowerBiAccruals({ month: MONTH, rows: ROWS, facts: FACTS, today: "2026-10-19" }),
    );
    expect(rows[0]).toMatchObject({
      closingMonth: MONTH,
      accrualDate: CLOSING,
      endCustomer: "ACME SAS",
      vatRate: "0.200000",
      invoiceDate: "2026-10-31",
      paymentDelayDays: 60,
      datePaymentExpected: "2026-12-30",
      periodStartDate: "2026-09-01",
      lineNo: 1,
      currency: "EUR",
    });
  });

  it("remplace les accruals actifs d'un mois à la revalidation (anciens conservés en superseded)", async () => {
    const db = await createTestDb();
    const rows = accrualInsertRows(MONTH, buildPowerBiAccruals({ month: MONTH, rows: ROWS, facts: FACTS }));
    const other = accrualInsertRows(
      "2026-08",
      buildPowerBiAccruals({ month: "2026-08", rows: ROWS, facts: FACTS }),
    );

    expect(await activeFaeValidation(db, MONTH)).toBeNull();
    const otherMonth = await replaceFaeAccruals(db, {
      month: "2026-08",
      validatedBy: "a@bios.fr",
      draftRevision: 1,
      rows: other,
    });
    const first = await replaceFaeAccruals(db, {
      month: MONTH,
      validatedBy: "a@bios.fr",
      draftRevision: 2,
      rows,
    });
    expect(first).toMatchObject({ inserted: 2, superseded: 0 });

    const second = await replaceFaeAccruals(db, {
      month: MONTH,
      validatedBy: "b@bios.fr",
      draftRevision: 5,
      rows: rows.slice(0, 1),
    });
    expect(second).toMatchObject({ inserted: 1, superseded: 2 });

    const all = await db.select().from(faeAccrual).where(eq(faeAccrual.closingMonth, MONTH));
    expect(all).toHaveLength(3);
    const active = all.filter((r) => r.status === "active");
    const old = all.filter((r) => r.status === "superseded");
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      validationId: second.validationId,
      validatedBy: "b@bios.fr",
      sourceDraftRevision: 5,
    });
    expect(old).toHaveLength(2);
    for (const row of old) {
      expect(row.validationId).toBe(first.validationId);
      expect(row.supersededByValidationId).toBe(second.validationId);
      expect(row.supersededAt).not.toBeNull();
    }

    // L'autre mois n'est pas touché.
    const untouched = await db
      .select()
      .from(faeAccrual)
      .where(and(eq(faeAccrual.closingMonth, "2026-08"), eq(faeAccrual.status, "active")));
    expect(untouched).toHaveLength(2);
    expect(untouched[0].validationId).toBe(otherMonth.validationId);

    const current = await activeFaeValidation(db, MONTH);
    expect(current).toMatchObject({
      validationId: second.validationId,
      validatedBy: "b@bios.fr",
      rows: 1,
      totalHt: "1000.00",
      totalTtc: "1200.00",
      draftRevision: 5,
    });
    expect(current?.validatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("deux validations simultanées laissent un seul jeu actif", async () => {
    const db = await createTestDb();
    const rows = accrualInsertRows(MONTH, buildPowerBiAccruals({ month: MONTH, rows: ROWS, facts: FACTS }));
    await Promise.all([
      replaceFaeAccruals(db, { month: MONTH, validatedBy: "a@bios.fr", draftRevision: 1, rows }),
      replaceFaeAccruals(db, { month: MONTH, validatedBy: "b@bios.fr", draftRevision: 2, rows }),
    ]);
    const active = await db
      .select()
      .from(faeAccrual)
      .where(and(eq(faeAccrual.closingMonth, MONTH), eq(faeAccrual.status, "active")));
    expect(new Set(active.map((r) => r.validationId)).size).toBe(1);
    expect(active).toHaveLength(2);
  });
});
