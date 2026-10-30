import { describe, expect, it } from "vitest";
import type { IsoMonth } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { EMPTY_REFERENCE } from "../reference/invoice-reference";
import { type EngineContext, generateScenario } from "./engine";
import { CLOSING, flat, MONTHS, mrrLine, referenceOf, scenarioOf } from "./fixtures";
import type { ForecastRow } from "./types";

/**
 * Port de `legacy/tests/test_forecast_engine.py` (prototype forecast_v2 et contraintes du dépôt) sur des
 * lignes MRR synthétiques. Le référentiel Excel n'existe plus : TVA, client facturé et délais viennent
 * des factures synthétiques (`referenceOf`).
 */

function run(
  lines: ReturnType<typeof mrrLine>[],
  options: { reference?: EngineContext["reference"]; allowIncomplete?: boolean; fmt?: "v6" | "v2" } = {},
) {
  const ctx: EngineContext = {
    reference: options.reference ?? EMPTY_REFERENCE,
    manual: {},
    allowIncomplete: options.allowIncomplete ?? true,
  };
  return generateScenario(scenarioOf(lines, options.fmt ?? "v2"), CLOSING, ctx);
}

const at = (rows: ForecastRow[], start: string) => rows.filter((r) => r.periodStartDate === start);
const byStatus = (rows: ForecastRow[]) =>
  Object.fromEntries(rows.map((r) => [r.salesStatus as string, r.baseAmountExVat]));

describe("mensuel", () => {
  it("facture le 1er du mois, après la clôture seulement", () => {
    const { rows } = run([mrrLine({ closing: flat(1000) })]);
    expect(rows).toHaveLength(16); // sept. 2026 -> déc. 2027
    expect(rows.map((r) => r.periodStartDate).sort()[0]).toBe("2026-09-01");
    expect(
      rows.every((r) => r.invoiceDate === r.periodStartDate && r.accrualDate === r.periodStartDate),
    ).toBe(true);
    expect(at(rows, "2026-09-01")[0].periodEndDate).toBe("2026-09-30");
    expect(rows.every((r) => r.salesStatus === "Carry-over")).toBe(true);
  });

  it("ne génère que des périodes postérieures à la clôture", () => {
    const { rows, decisions } = run([mrrLine({ closing: flat(1000) })]);
    expect(rows.every((r) => (r.periodStartDate as string) > "2026-08-31")).toBe(true);
    expect(decisions.every((d) => d.period > CLOSING)).toBe(true);
  });
});

describe("ancrage", () => {
  it("Billing start date l'emporte sur l'Annual renewal date", () => {
    const line = mrrLine({
      mode: "Annual",
      closing: flat(1000),
      renewal: "2024-10-01",
      billingStart: "2025-01-01",
    });
    const { rows } = run([line]);
    expect(rows.map((r) => r.periodStartDate)).toEqual(["2027-01-01"]);
    expect(rows[0].baseAmountExVat).toBe("12000.00");
    expect(rows[0].periodEndDate).toBe("2027-12-31");
  });

  it("garde le jour de la date de renouvellement", () => {
    const { rows } = run([mrrLine({ mode: "Annual", closing: flat(10800), renewal: "2024-12-15" })]);
    expect(rows.map((r) => r.invoiceDate).sort()).toEqual(["2026-12-15", "2027-12-15"]);
    expect(at(rows, "2026-12-15")[0].periodEndDate).toBe("2027-12-14");
  });

  it("une ligne nouvelle sans date prend le 1er mois de MRR (alerte)", () => {
    const line = mrrLine({
      mode: "Semi-annual",
      closing: flat(2000, "2026-12"),
      movements: { "New|2026-12": 2000 },
    });
    const { rows, alerts } = run([line]);
    const sorted = [...rows].sort((a, b) => (a.invoiceDate as string).localeCompare(b.invoiceDate as string));
    expect(sorted.map((r) => r.invoiceDate)).toEqual(["2026-12-01", "2027-06-01", "2027-12-01"]);
    expect(sorted[0].baseAmountExVat).toBe("12000.00");
    expect(sorted[0].salesStatus).toBe("New");
    expect(sorted[1].salesStatus).toBe("Carry-over"); // nouvel exercice
    expect(alerts.filter((a) => a.code === "ANCHOR_FIRST_MRR_MONTH")).toHaveLength(1);
  });

  it("trimestriel : facture d'avance de 3 mois, mois alignés sur l'ancrage", () => {
    const { rows } = run([mrrLine({ mode: "Quarterly", closing: flat(1000), billingStart: "2026-01-10" })]);
    expect(rows.map((r) => r.invoiceDate).sort()).toEqual([
      "2026-10-10",
      "2027-01-10",
      "2027-04-10",
      "2027-07-10",
      "2027-10-10",
    ]);
    expect(rows[0].baseAmountExVat).toBe("3000.00");
    expect(at(rows, "2026-10-10")[0].periodEndDate).toBe("2027-01-09");
  });

  it("un mois non aligné est NOT_DUE, un mois sans MRR est NO_AMOUNT", () => {
    const line = mrrLine({
      mode: "Annual",
      closing: flat(1000, undefined, "2027-06"),
      renewal: "2024-12-01",
    });
    const { decisions } = run([line]);
    const status = Object.fromEntries(decisions.map((d) => [d.period, d.status]));
    expect(status["2026-12"]).toBe("INCOMPLETE"); // sans facture : client inconnu, mais généré
    expect(status["2026-11"]).toBe("NOT_DUE");
    expect(status["2027-07"]).toBe("NO_AMOUNT");
  });
});

describe("statuts de vente", () => {
  it("un reclassement entre lignes d'un même client reste en Carry-over", () => {
    const old = mrrLine({
      sub: "Licence Entreprise",
      closing: flat(6000, undefined, "2026-08"),
      movements: { "Upsell|2026-09": -6000 },
    });
    const next = mrrLine({
      sub: "License SaaS",
      closing: flat(11000, "2026-09"),
      movements: { "Upsell|2026-09": 11000 },
      row: 11,
    });
    const { rows } = run([old, next]);
    expect(byStatus(at(rows, "2026-09-01"))).toEqual({ "Carry-over": "6000.00", Upsell: "5000.00" });
  });

  it("le Carry-over repart de zéro à chaque exercice civil", () => {
    const line = mrrLine({
      closing: { ...flat(1000, undefined, "2026-09"), ...flat(1500, "2026-10") },
      movements: { "Upsell|2026-10": 500 },
    });
    const { rows } = run([line]);
    expect(byStatus(at(rows, "2026-10-01"))).toEqual({ "Carry-over": "1000.00", Upsell: "500.00" });
    expect(byStatus(at(rows, "2027-01-01"))).toEqual({ "Carry-over": "1500.00" });
  });

  it("cumule les mouvements de l'exercice jusqu'au mois facturé", () => {
    const line = mrrLine({
      closing: {
        ...flat(1000, undefined, "2026-09"),
        ...flat(1300, "2026-10", "2026-11"),
        ...flat(1200, "2026-12"),
      },
      movements: { "Upsell|2026-10": 300, "Downsell|2026-12": -100 },
    });
    const { rows } = run([line]);
    expect(byStatus(at(rows, "2026-11-01"))).toEqual({ "Carry-over": "1000.00", Upsell: "300.00" });
    expect(byStatus(at(rows, "2026-12-01"))).toEqual({
      "Carry-over": "1000.00",
      Upsell: "300.00",
      Downsell: "-100.00",
    });
  });
});

describe("hausse de MRR en cours de période facturée d'avance", () => {
  it("facture la hausse chaque mois jusqu'au prochain ancrage", () => {
    const line = mrrLine({
      mode: "Annual",
      closing: { ...flat(1000, undefined, "2027-02"), ...flat(1500, "2027-03") },
      movements: { "Upsell|2027-03": 500 },
      billingStart: "2026-12-01",
    });
    const { rows } = run([line]);
    const annual = at(rows, "2026-12-01");
    expect(annual.map((r) => r.baseAmountExVat)).toEqual(["12000.00"]);
    const monthly = rows.filter((r) => r.note);
    expect(monthly.map((r) => r.periodStartDate)).toEqual(
      MONTHS.filter((m) => m >= "2027-03" && m <= "2027-11").map((m) => `${m}-01`),
    );
    expect(monthly.every((r) => r.baseAmountExVat === "500.00" && r.salesStatus === "Upsell")).toBe(true);
    expect(monthly[0].periodEndDate).toBe("2027-03-31");
  });

  it("ne rembourse pas une baisse en cours de période", () => {
    const line = mrrLine({
      mode: "Annual",
      closing: { ...flat(1000, undefined, "2027-02"), ...flat(800, "2027-03") },
      movements: { "Downsell|2027-03": -200 },
      billingStart: "2026-12-01",
    });
    const { rows } = run([line]);
    expect(rows.filter((r) => r.note)).toHaveLength(0);
  });
});

describe("décisions, montants et traçabilité", () => {
  const known = referenceOf(
    Array.from({ length: 5 }, (_, index) => ({
      invoiceId: `F${index + 1}`,
      datePaid: "2025-02-15",
    })),
  ); // cinq paiements client, médiane : 45 jours

  it("arrondit au centime (demi loin de zéro) ; TVA, client facturé et délai viennent des factures", () => {
    const { rows, decisions } = run([mrrLine({ closing: flat("1000.004") })], { reference: known });
    const row = rows[0];
    expect(row.baseAmountExVat).toBe("1000.00");
    expect(row.amountVat).toBe("200.00");
    expect(row.amountIncVat).toBe("1200.00");
    expect(row.billableCustomer).toBe("Client SA");
    expect(row.datePaymentExpected).toBe("2026-10-16"); // 2026-09-01 + 45 j
    expect(row.status).toBe("READY");
    expect(new Set(decisions.map((d) => d.status))).toEqual(new Set(["READY"]));
    const half = run([mrrLine({ closing: flat("1000.005") })], { reference: known }).rows[0];
    expect(half.baseAmountExVat).toBe("1000.01");
    const negative = run([mrrLine({ customer: "NBN", closing: flat("-1000.005") })], { reference: known })
      .rows[0];
    expect(negative.baseAmountExVat).toBe("-1000.01");
  });

  it("TVA à 0 % : montant TTC = HT", () => {
    const zero = referenceOf([{ vatRate: "0" }]);
    const row = run([mrrLine({ closing: flat(1000) })], { reference: zero }).rows[0];
    expect(row.amountVat).toBe("0.00");
    expect(row.amountIncVat).toBe("1000.00");
    expect(row.vatRate).toBe("0");
  });

  it("conserve la cellule source et l'origine de l'ancrage", () => {
    const line = mrrLine({ mode: "Annual", closing: flat(1000), renewal: "2024-12-15" });
    const row = run([line], { reference: known }).rows[0];
    expect(row.sourceRefs[0]).toMatchObject({
      sheet: "2608_BaseCase",
      row: 10,
      cell: "X10",
      role: "Closing",
    });
    expect(row.sourceRefs[1]).toEqual({
      role: "Ancrage",
      origin: "Annual renewal date (MRR)",
      date: "2024-12-15",
    });
    expect(row.anchorOrigin).toBe("Annual renewal date (MRR)");
  });

  it("un mode de facturation inconnu bloque la décision", () => {
    const line = mrrLine({ mode: "Biweekly", closing: flat(500), code: "SUOTH-FR-XXX", row: 11 });
    const { decisions } = run([line], { reference: known });
    expect(new Set(decisions.map((d) => d.status))).toEqual(new Set(["BLOCKED"]));
    expect(decisions[0].issues[0].code).toBe("UNKNOWN_BILLING_MODE");
  });

  it("TVA absente : alerte en mode HT, blocage en mode strict", () => {
    const noVat = referenceOf([{ vatRate: null }]);
    const ht = run([mrrLine({ closing: flat(1000) })], { reference: noVat });
    expect(new Set(ht.rows.map((r) => r.status))).toEqual(new Set(["INCOMPLETE"]));
    expect(ht.rows.every((r) => r.amountVat === null && r.amountIncVat === null)).toBe(true);
    expect(ht.rows[0].alerts).toContain("taux de TVA absent");
    const strict = run([mrrLine({ closing: flat(1000) })], { reference: noVat, allowIncomplete: false });
    expect(new Set(strict.rows.map((r) => r.status))).toEqual(new Set(["BLOCKED"]));
    expect(new Set(strict.decisions.map((d) => d.status))).toEqual(new Set(["BLOCKED"]));
  });

  it("n'invente jamais le client facturé d'un client inconnu", () => {
    const { rows } = run([mrrLine({ customer: "Inconnu", code: "SUINC-FR-XXX", closing: flat(1000) })], {
      reference: known,
    });
    expect(rows.every((r) => r.billableCustomer === null && r.vatRate === null)).toBe(true);
    expect(rows[0].alerts).toContain("aucune facture Fact_Revenue ni saisie");
  });

  it("délai : médiane globale avec alerte quand l'historique est insuffisant, sinon vide", () => {
    const other = referenceOf([
      { endCustomer: "Autre", longCode: "SUAUT-FR-XXX", invoiceDate: "2025-01-01", datePaid: "2025-03-03" },
      {
        invoiceId: "F2",
        endCustomer: "Client",
        longCode: "SUCLI-FR-XXX",
        datePaid: null,
        paymentStatus: "Unpaid",
      },
    ]);
    const row = run([mrrLine({ closing: flat(1000) })], { reference: other }).rows[0];
    expect(row.datePaymentExpected).toBe("2026-11-01"); // 2026-09-01 + 61 j (médiane globale)
    expect(row.status).toBe("INCOMPLETE");
    expect(row.alerts).toContain("médiane globale");
    const none = referenceOf([{ datePaid: null, paymentStatus: "Unpaid" }]);
    expect(
      run([mrrLine({ closing: flat(1000) })], { reference: none }).rows[0].datePaymentExpected,
    ).toBeNull();
  });

  it("les conditions de paiement ne sont jamais reprises des factures", () => {
    const withTerms = referenceOf([{ paymentTerms: "60_days" }]);
    expect(run([mrrLine({ closing: flat(1000) })], { reference: withTerms }).rows[0].paymentTerms).toBeNull();
  });
});

describe("services", () => {
  const withServices = (amount: string, month: IsoMonth = "2026-09") => {
    const sc = scenarioOf([]);
    sc.services = [
      {
        customer: "Client",
        key: "Client",
        projectCode: null,
        projectName: null,
        subCategory: null,
        vatByMonth: new Map(),
        values: new Map([[month, { amount: new D(amount), ref: null }]]),
      },
    ];
    return sc;
  };
  const ctx = (reference: EngineContext["reference"]): EngineContext => ({
    reference,
    manual: {},
    allowIncomplete: true,
  });

  it("PS mensuels (v2) : catégorie Services, statut Upsell, fin de mois", () => {
    const known = referenceOf([
      {
        revenueCategory: "Services",
        revenueSubCategory: "Fixed Fee",
        longCode: "SECLI-PS",
        shortCode: "SECLI",
      },
    ]);
    const { rows } = generateScenario(withServices("2500"), CLOSING, ctx(known));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      revenueCategory: "Services",
      salesStatus: "Upsell",
      periodStartDate: "2026-09-01",
      periodEndDate: "2026-09-30",
      baseAmountExVat: "2500.00",
      kind: "services",
      longCode: "SECLI-PS",
    });
  });

  it("des PS absents des factures sont signalés (SERVICE_UNKNOWN)", () => {
    const { rows } = generateScenario(withServices("100"), CLOSING, ctx(EMPTY_REFERENCE));
    expect(rows[0].status).toBe("INCOMPLETE");
    expect(rows[0].alerts).toContain("aucune facture de services");
  });

  it("un avoir de PS (montant négatif) garde son signe", () => {
    const { rows } = generateScenario(withServices("-250.555"), CLOSING, ctx(EMPTY_REFERENCE));
    expect(rows[0].baseAmountExVat).toBe("-250.56");
  });
});
