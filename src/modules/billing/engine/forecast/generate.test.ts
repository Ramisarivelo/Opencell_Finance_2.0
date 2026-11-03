import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import { addDays } from "@/lib/core/dates";
import { makeFormat } from "@/lib/core/format";
import { issueText } from "../../issue-text";
import { buildInvoiceReference, EMPTY_REFERENCE } from "../reference/invoice-reference";
import { billingSource, flat, invoice, referenceOf } from "./fixtures";
import { generateForecast } from "./generate";
import { isNegativeAllowedCustomer, NEGATIVE_MRR_CODE } from "./negative-mrr";

const known = referenceOf([{ endCustomer: "Acme", longCode: "SUACM-FR-XXX", billableCustomer: "Acme SA" }]);
const lineOf = (customer: string, closing: Record<string, number | string>, extra = {}) => ({
  customer,
  code: "SUACM-FR-XXX",
  closing,
  ...extra,
});

describe("isNegativeAllowedCustomer", () => {
  it.each([
    "NBN",
    "nbn",
    "NBN Co",
    "nbi",
    "NBI ",
    "N.B.I - NBI",
    "Nbn-Co",
    "NBN  Ltd",
    "Évolution NBN",
  ])("accepte %s", (name) => {
    expect(isNegativeAllowedCustomer(name)).toBe(true);
  });
  it.each(["Banbnx", "NBNX", "Anbi", "Nbnbi", "Acme", "", null, undefined, "NB N"])("refuse %s", (name) => {
    expect(isNegativeAllowedCustomer(name)).toBe(false);
  });
});

describe("MRR négatif sur un mois futur", () => {
  const negative = { ...flat(1000), "2027-03": -400 };

  it("bloque la génération pour un client ordinaire (clôture 2026-08)", () => {
    const result = generateForecast(billingSource([lineOf("Acme", negative)]), { reference: known });
    expect(result.errors.map((e) => e.code)).toContain(NEGATIVE_MRR_CODE);
    expect(result.errors.find((e) => e.code === NEGATIVE_MRR_CODE)?.params).toMatchObject({
      month: "2027-03",
    });
    expect(result.metadata.complete).toBe(false);
    const blocked = result.decisions.filter((d) => d.status === "BLOCKED");
    expect(blocked.map((d) => d.period)).toEqual(["2027-03"]);
    // Le mois bloqué ne produit aucune ligne.
    expect(result.forecasts.BC.some((r) => r.periodStartDate === "2027-03-01")).toBe(false);
  });

  it("bloque aussi en mode strict", () => {
    const result = generateForecast(billingSource([lineOf("Acme", negative)]), {
      reference: known,
      allowIncomplete: false,
    });
    expect(result.errors.some((e) => e.code === NEGATIVE_MRR_CODE)).toBe(true);
  });

  it.each(["NBN", "NBI", "nbn Co"])("laisse passer %s et facture un avoir (signe conservé)", (customer) => {
    const reference = referenceOf([
      ...Array.from({ length: 5 }, (_, index) => ({
        invoiceId: `F${index + 1}`,
        endCustomer: customer,
        longCode: "SUACM-FR-XXX",
        billableCustomer: customer,
      })),
    ]);
    const result = generateForecast(billingSource([lineOf(customer, negative)]), { reference });
    expect(result.errors.filter((e) => e.code === NEGATIVE_MRR_CODE)).toHaveLength(0);
    const row = result.forecasts.BC.find((r) => r.periodStartDate === "2027-03-01");
    expect(row).toBeDefined();
    expect(row?.baseAmountExVat).toBe("-400.00");
    expect(row?.amountVat).toBe("-80.00");
    expect(row?.amountIncVat).toBe("-480.00");
    expect(row?.status).toBe("READY");
    expect(row?.datePaymentExpected).not.toBeNull();
  });

  it("n'est pas bloquant sur un mois ≤ clôture (réel)", () => {
    const past = { ...flat(1000), "2026-05": -300 };
    const result = generateForecast(billingSource([lineOf("Acme", past)]), { reference: known });
    expect(result.errors.filter((e) => e.code === NEGATIVE_MRR_CODE)).toHaveLength(0);
    expect(result.metadata.complete).toBe(true);
  });

  it("annuel : un MRR négatif bloque même un mois non facturé", () => {
    const source = billingSource([lineOf("Acme", negative, { mode: "Annual", startDate: "2026-01-01" })]);
    const result = generateForecast(source, { reference: known });
    expect(result.errors.some((e) => e.code === NEGATIVE_MRR_CODE)).toBe(true);
  });

  it("le message est rendu en français et en anglais", () => {
    const result = generateForecast(billingSource([lineOf("Acme", negative)]), { reference: known });
    const found = result.errors.find((e) => e.code === NEGATIVE_MRR_CODE);
    expect(found).toBeDefined();
    for (const locale of ["fr", "en"] as const) {
      const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "billing" });
      const text = issueText(
        t as unknown as Parameters<typeof issueText>[0],
        makeFormat(locale),
        found as NonNullable<typeof found>,
      );
      expect(text).toMatch(locale === "fr" ? /MRR négatif/ : /negative MRR/);
      expect(text).toContain("NBN");
    }
  });
});

describe("options additives", () => {
  const two = billingSource([lineOf("Acme", flat(1000)), lineOf("Acme", flat(2000), { scenario: "MC" })]);

  it("scenarios : ne génère que les scénarios demandés", () => {
    const all = generateForecast(two, { reference: known });
    expect(all.codes).toEqual(["BC", "MC"]);
    const only = generateForecast(two, { reference: known, scenarios: ["mc"] });
    expect(only.codes).toEqual(["MC"]);
    expect(only.forecasts.BC).toBeUndefined();
    expect(only.forecasts.MC.length).toBe(all.forecasts.MC.length);
    expect(Object.keys(only.metadata.scenarios)).toEqual(["MC"]);
  });

  it("applique la médiane client à cinq paiements et conserve le mode global explicite", () => {
    const paidInvoices = (client: string, delays: number[], category: string) =>
      delays.map((days, index) =>
        invoice({
          invoiceId: `${client}-${index}`,
          endCustomer: client,
          longCode: client === "Acme" ? "SUCLI-FR-XXX" : `SU${client}-FR-XXX`,
          invoiceDate: "2025-01-01",
          datePaid: addDays("2025-01-01", days),
          revenueCategory: category,
        }),
      );
    const reference = buildInvoiceReference(
      [
        ...paidInvoices("Acme", [20, 30, 40, 50, 60], "License"),
        ...paidInvoices("Other", [100, 110, 120, 130, 140], "License"),
        ...paidInvoices("Services", [200, 210, 220, 230, 240], "Services"),
      ],
      null,
      "2026-09-01",
    );
    const source = billingSource([lineOf("Acme", flat(1000), { code: "SUCLI-FR-XXX" })]);
    const customer = generateForecast(source, { reference });
    const global = generateForecast(source, { reference, paymentDelayMode: "global" });
    const days = (r: { periodStartDate: string | null; datePaymentExpected: string | null }) =>
      (Date.parse(`${r.datePaymentExpected}T00:00:00Z`) - Date.parse(`${r.periodStartDate}T00:00:00Z`)) /
      86400000;
    expect(days(customer.forecasts.BC[0])).toBe(40);
    expect(days(global.forecasts.BC[0])).toBe(120);
    expect(reference.delays.globalDays).toBe(120);
    expect(global.warnings.some((w) => w.code === "DELAY_FROM_HISTORY")).toBe(false);
  });

  it("utilise la médiane catégorie après moins de cinq paiements client", () => {
    const paidInvoices = (client: string, delays: number[], category: string) =>
      delays.map((days, index) =>
        invoice({
          invoiceId: `${client}-${index}`,
          endCustomer: client,
          longCode: client === "Acme" ? "SUCLI-FR-XXX" : `SU${client}-FR-XXX`,
          invoiceDate: "2025-01-01",
          datePaid: addDays("2025-01-01", days),
          revenueCategory: category,
        }),
      );
    const reference = buildInvoiceReference(
      [
        ...paidInvoices("Acme", [10, 20, 30, 40], "License"),
        ...paidInvoices("Other", [100, 110, 120, 130, 140], "License"),
        ...paidInvoices("Services", [200, 210, 220, 230, 240], "Services"),
      ],
      null,
      "2026-09-01",
    );
    const result = generateForecast(billingSource([lineOf("Acme", flat(1000), { code: "SUCLI-FR-XXX" })]), {
      reference,
    });
    const days = (r: { periodStartDate: string | null; datePaymentExpected: string | null }) =>
      (Date.parse(`${r.datePaymentExpected}T00:00:00Z`) - Date.parse(`${r.periodStartDate}T00:00:00Z`)) /
      86400000;
    expect(reference.delays.lookup.acme).toBeUndefined();
    expect(reference.delays.categoryLookup.license).toBe(100);
    expect(days(result.forecasts.BC[0])).toBe(100);
    expect(result.warnings.some((w) => w.code === "DELAY_FROM_CATEGORY")).toBe(true);
  });
});

describe("référence issue des factures", () => {
  it("écarte les écritures d'abonnement (Accrual) du reclassement", () => {
    const reference = buildInvoiceReference(
      [
        invoice({ invoiceDate: "2026-06-01", billableCustomer: "Vrai payeur" }),
        invoice({
          invoiceId: "A1",
          invoiceDate: "2026-10-15",
          billableCustomer: "Écriture",
          vatRate: "0",
          transType: "Accrual",
        }),
      ],
      null,
      "2026-12-01",
    );
    const result = generateForecast(billingSource([lineOf("Client", flat(1000), { code: "SUCLI-FR-XXX" })]), {
      reference,
    });
    expect(result.forecasts.BC[0].billableCustomer).toBe("Vrai payeur");
    expect(result.forecasts.BC[0].vatRate).toBe("0.2");
  });

  it("délais : inclut Legacy et déduplique les lignes d'une même facture", () => {
    const lines = [
      invoice({ invoiceId: "P", datePaid: "2025-02-01", source: "Pennylane" }), // 31 j
      invoice({ invoiceId: "L", invoiceLineId: "2", datePaid: "2025-04-11", source: "Legacy" }), // 100 j
      invoice({ invoiceId: "P", invoiceLineId: "2", datePaid: "2025-02-01", source: "Pennylane" }),
      invoice({
        invoiceId: "U",
        datePaid: "2025-06-01",
        paymentStatus: "Unpaid",
      }),
      invoice({
        invoiceId: "Future",
        datePaid: "2026-09-02",
      }),
    ];
    const delays = buildInvoiceReference(lines, null, "2026-09-01").delays;
    expect(delays.globalDays).toBe(66);
    expect(delays.observations).toBe(2);
    expect(
      buildInvoiceReference(
        [invoice({ invoiceDate: "2025-01-01", datePaid: "2025-02-01" })],
        null,
        "2026-09-01",
        { cutoff: "2025-01-31" },
      ).delays.observations,
    ).toBe(0);
  });

  it("client facturé et TVA : facture la plus récente du code, quelle que soit la sous-catégorie", () => {
    const reference = buildInvoiceReference(
      [
        invoice({
          invoiceId: "A",
          invoiceDate: "2026-03-01",
          revenueSubCategory: "Advanced Support",
          billableCustomer: "Ancien",
        }),
        invoice({
          invoiceId: "B",
          invoiceDate: "2026-07-01",
          revenueSubCategory: "License",
          billableCustomer: "Récent",
        }),
      ],
      null,
      "2026-12-01",
    );
    const result = generateForecast(
      billingSource([lineOf("Client", flat(1000), { sub: "Advanced Support", code: "SUCLI-FR-XXX" })]),
      {
        reference,
      },
    );
    expect(result.forecasts.BC[0].billableCustomer).toBe("Récent");
  });

  it("repli sur les habitudes du client (même End customer) quand le code n'a aucune facture", () => {
    const reference = buildInvoiceReference(
      [invoice({ billableCustomer: "Payeur", vatRate: "0.2" })],
      null,
      "2026-09-01",
    );
    const result = generateForecast(billingSource([lineOf("Client", flat(1000), { code: "SUCLI-FR-NEW" })]), {
      reference,
    });
    expect(result.forecasts.BC[0]).toMatchObject({
      billableCustomer: "Payeur",
      vatRate: "0.2",
      status: "INCOMPLETE",
    });
  });
});

describe("génération (ports de test_billing / test_mrr_v6)", () => {
  it("clôture inconnue : génération bloquée, sauf clôture forcée", () => {
    const source = billingSource([lineOf("Acme", flat(1000))], null);
    const blocked = generateForecast(source, { reference: known });
    expect(blocked.errors.map((e) => e.code)).toContain("CLOSING_UNKNOWN");
    expect(blocked.metadata.generatedRows).toBe(0);
    const forced = generateForecast(source, { reference: known, closing: "2026-08" });
    expect(forced.errors).toEqual([]);
    expect(forced.metadata.complete).toBe(true);
  });

  it("une clôture forcée borne l'horizon ; une clôture illisible est une erreur", () => {
    const source = billingSource([lineOf("Acme", flat(1000))]);
    const forced = generateForecast(source, { reference: known, closing: "2027-11" });
    expect(forced.metadata.closingMonth).toBe("2027-11");
    expect(forced.forecasts.BC.map((r) => r.periodStartDate)).toEqual(["2027-12-01"]);
    const bad = generateForecast(source, { reference: known, closing: "pas une date" });
    expect(bad.errors.map((e) => e.code)).toContain("INVALID_CLOSING");
  });

  it("v6 : le Start date ancre la facture annuelle (jour conservé, fin = veille)", () => {
    const source = billingSource([lineOf("Acme", flat(50), { mode: "Annual", startDate: "2025-10-15" })]);
    const rows = generateForecast(source, { reference: known }).forecasts.BC;
    expect(rows.map((r) => r.invoiceDate)).toEqual(["2026-10-15", "2027-10-15"]);
    expect(rows[0]).toMatchObject({ baseAmountExVat: "600.00", periodEndDate: "2027-10-14" });
    expect(rows[0].sourceRefs[1]).toMatchObject({ origin: "Start date (MRR v6)" });
  });

  it("v6 : sans Start date, le 1er mois de MRR est utilisé avec une alerte", () => {
    const source = billingSource([lineOf("Acme", flat(30, "2026-09"), { mode: "Quarterly" })]);
    const result = generateForecast(source, { reference: EMPTY_REFERENCE });
    const rows = result.forecasts.BC.filter((r) => r.periodStartDate && r.periodStartDate <= "2026-12-31");
    expect(rows.map((r) => r.invoiceDate)).toEqual(["2026-09-01", "2026-12-01"]);
    expect(new Set(rows.map((r) => r.status))).toEqual(new Set(["INCOMPLETE"]));
    expect(result.warnings.map((w) => w.code)).toContain("START_DATE_MISSING");
  });

  it("un résidu de MRR (< 1 €) est généré avec une alerte", () => {
    const source = billingSource([
      lineOf("Acme", { ...flat(5, undefined, "2026-08"), ...flat("0.33", "2026-09") }),
    ]);
    const rows = generateForecast(source, { reference: known }).forecasts.BC;
    expect(new Set(rows.map((r) => r.baseAmountExVat))).toEqual(new Set(["0.33"]));
    expect(rows.every((r) => r.alerts?.includes("résidu de MRR"))).toBe(true);
  });

  it("une source invalide ou vide reste sans ligne, avec ses erreurs conservées", () => {
    const invalid = billingSource([lineOf("Acme", flat(1))]);
    invalid.errors = [{ code: "X", message: "m", severity: "ERROR", blocking: true }];
    invalid.metadata.valid = false;
    const result = generateForecast(invalid, { reference: known });
    expect(result.errors.map((e) => e.code)).toEqual(["X"]);
    expect(result.metadata.generatedRows).toBe(0);
    const empty = generateForecast(billingSource([]), { reference: known });
    expect(empty.warnings.map((w) => w.code)).toContain("NO_DATA");
    expect(empty.codes).toEqual([]);
  });
});
