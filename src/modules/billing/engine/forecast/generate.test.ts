import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import { createTranslator } from "next-intl";
import { makeFormat } from "@/lib/core/format";
import { issueText } from "../../issue-text";
import { buildInvoiceReference } from "../reference/invoice-reference";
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
  it.each(["NBN", "nbn", "NBN Co", "nbi", "NBI ", "N.B.I - NBI", "Nbn-Co", "NBN  Ltd", "Évolution NBN"])(
    "accepte %s",
    (name) => {
      expect(isNegativeAllowedCustomer(name)).toBe(true);
    },
  );
  it.each(["Banbnx", "NBNX", "Anbi", "Nbnbi", "Acme", "", null, undefined, "NB N"])("refuse %s", (name) => {
    expect(isNegativeAllowedCustomer(name)).toBe(false);
  });
});

describe("MRR négatif sur un mois futur", () => {
  const negative = { ...flat(1000), "2027-03": -400 };

  it("bloque la génération pour un client ordinaire (clôture 2026-08)", () => {
    const result = generateForecast(billingSource([lineOf("Acme", negative)]), { reference: known });
    expect(result.errors.map((e) => e.code)).toContain(NEGATIVE_MRR_CODE);
    expect(result.errors.find((e) => e.code === NEGATIVE_MRR_CODE)?.params).toMatchObject({ month: "2027-03" });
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
    const reference = referenceOf([{ endCustomer: customer, longCode: "SUACM-FR-XXX", billableCustomer: customer }]);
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
    const source = billingSource([
      lineOf("Acme", negative, { mode: "Annual", startDate: "2026-01-01" }),
    ]);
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
  const two = billingSource([
    lineOf("Acme", flat(1000)),
    lineOf("Acme", flat(2000), { scenario: "MC" }),
  ]);

  it("scenarios : ne génère que les scénarios demandés", () => {
    const all = generateForecast(two, { reference: known });
    expect(all.codes).toEqual(["BC", "MC"]);
    const only = generateForecast(two, { reference: known, scenarios: ["mc"] });
    expect(only.codes).toEqual(["MC"]);
    expect(only.forecasts.BC).toBeUndefined();
    expect(only.forecasts.MC.length).toBe(all.forecasts.MC.length);
    expect(Object.keys(only.metadata.scenarios)).toEqual(["MC"]);
  });

  it("paymentDelayMode : moyenne du client (défaut) ou moyenne globale", () => {
    const reference = buildInvoiceReference(
      [
        invoice({ invoiceDate: "2025-01-01", datePaid: "2025-02-15" }), // Acme : 45 j
        invoice({ endCustomer: "Acme", invoiceId: "F2", invoiceDate: "2025-01-01", datePaid: "2025-02-15" }),
        invoice({
          endCustomer: "Autre",
          longCode: "SUAUT-FR-XXX",
          invoiceId: "F3",
          invoiceDate: "2025-01-01",
          datePaid: "2025-05-02", // 121 j
        }),
      ].map((line) => ({ ...line, endCustomer: line.endCustomer === "Client" ? "Acme" : line.endCustomer })),
      null,
      "2026-09-01",
    );
    const source = billingSource([lineOf("Acme", flat(1000))]);
    const customer = generateForecast(source, { reference });
    const global = generateForecast(source, { reference, paymentDelayMode: "global" });
    const days = (r: { periodStartDate: string | null; datePaymentExpected: string | null }) =>
      (Date.parse(`${r.datePaymentExpected}T00:00:00Z`) - Date.parse(`${r.periodStartDate}T00:00:00Z`)) / 86400000;
    expect(days(customer.forecasts.BC[0])).toBe(45);
    expect(days(global.forecasts.BC[0])).toBe(reference.delays.globalDays);
    expect(reference.delays.globalDays).not.toBe(45);
    expect(global.warnings.some((w) => w.code === "DELAY_FROM_HISTORY")).toBe(false);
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

  it("délais : les paiements Legacy sont écartés par défaut, conservés avec delaySources « all »", () => {
    const lines = [
      invoice({ invoiceId: "P", datePaid: "2025-02-01", source: "Pennylane" }), // 31 j
      invoice({ invoiceId: "L", invoiceLineId: "2", datePaid: "2025-04-11", source: "Legacy" }), // 100 j
    ];
    expect(buildInvoiceReference(lines, null, "2026-09-01").delays.globalDays).toBe(31);
    expect(buildInvoiceReference(lines, null, "2026-09-01", { delaySources: "all" }).delays.globalDays).toBe(66);
  });

  it("client facturé et TVA : facture la plus récente du code, quelle que soit la sous-catégorie", () => {
    const reference = buildInvoiceReference(
      [
        invoice({ invoiceId: "A", invoiceDate: "2026-03-01", revenueSubCategory: "Advanced Support", billableCustomer: "Ancien" }),
        invoice({ invoiceId: "B", invoiceDate: "2026-07-01", revenueSubCategory: "License", billableCustomer: "Récent" }),
      ],
      null,
      "2026-12-01",
    );
    const result = generateForecast(billingSource([lineOf("Client", flat(1000), { sub: "Advanced Support", code: "SUCLI-FR-XXX" })]), {
      reference,
    });
    expect(result.forecasts.BC[0].billableCustomer).toBe("Récent");
  });

  it("repli sur les habitudes du client (même End customer) quand le code n'a aucune facture", () => {
    const reference = buildInvoiceReference([invoice({ billableCustomer: "Payeur", vatRate: "0.2" })], null, "2026-09-01");
    const result = generateForecast(
      billingSource([lineOf("Client", flat(1000), { code: "SUCLI-FR-NEW" })]),
      { reference },
    );
    expect(result.forecasts.BC[0]).toMatchObject({ billableCustomer: "Payeur", vatRate: "0.2", status: "READY" });
  });
});
