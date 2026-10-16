import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import {
  alignActuals,
  allocateInvoice,
  classifyInvoice,
  contentFromActuals,
  defaultHorizon,
  deriveActuals,
  reframeContent,
} from "./actuals";
import { periodRowsOf } from "./fact-fixtures";
import { DEFAULT_SCENARIOS, type MrrContent } from "./model";

function invoice(overrides: Partial<FactRevenueLine>): FactRevenueLine {
  return {
    invoiceId: "F1",
    invoiceLineId: "1",
    endCustomer: "ACME",
    billableCustomer: "ACME SAS",
    shortCode: "AC",
    longCode: "SU-ACME-01",
    project: "Licence",
    revenueCategory: "Licensing",
    revenueSubCategory: "Subscription",
    vatRate: "0.2",
    invoiceDate: "2026-01-31",
    accrualDate: null,
    periodStartDate: "2026-01-01",
    periodEndDate: "2026-01-31",
    dueDate: null,
    datePaid: null,
    paymentTerms: null,
    paymentStatus: null,
    baseAmountExVat: "1000.00",
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: "Base case",
    source: null,
    period: null,
    ...overrides,
  };
}

/** Fixtures « factures » → lignes Fact_Revenue par période avec leur MRR mensuel (modèle réel). */
function derive(
  invoices: FactRevenueLine[],
  options: { closingMonth: string; fromMonth: string },
) {
  return deriveActuals(periodRowsOf(invoices), options);
}

describe("classement des factures", () => {
  it("sépare Licensing, PS et autres", () => {
    expect(classifyInvoice({ revenueCategory: "Licensing", revenueSubCategory: "x" })).toBe("licensing");
    expect(classifyInvoice({ revenueCategory: "Recurring revenue", revenueSubCategory: null })).toBe(
      "licensing",
    );
    expect(classifyInvoice({ revenueCategory: "Professional Services", revenueSubCategory: null })).toBe(
      "ps",
    );
    expect(classifyInvoice({ revenueCategory: "Non recurring", revenueSubCategory: null })).toBe("ps");
    expect(classifyInvoice({ revenueCategory: "Hardware", revenueSubCategory: null })).toBe("other");
    expect(classifyInvoice({ revenueCategory: null, revenueSubCategory: "SaaS Hosting" })).toBe("licensing");
  });
});

describe("étalement d'une facture sur sa période", () => {
  it("répartit un trimestre civil en trois mois égaux", () => {
    const { allocations, coveredMonths } = allocateInvoice(
      invoice({ baseAmountExVat: "3000.00", periodStartDate: "2026-01-01", periodEndDate: "2026-03-31" }),
    );
    expect(allocations.map((a) => [a.month, a.amount.toFixed(2)])).toEqual([
      ["2026-01", "1000.00"],
      ["2026-02", "1000.00"],
      ["2026-03", "1000.00"],
    ]);
    expect(coveredMonths?.toNumber()).toBe(3);
  });

  it("proratise les mois partiels et garde le total au centime", () => {
    const { allocations } = allocateInvoice(
      invoice({ baseAmountExVat: "1000.00", periodStartDate: "2026-01-16", periodEndDate: "2026-04-15" }),
    );
    expect(allocations.map((a) => a.month)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04"]);
    const total = allocations.reduce((acc, a) => acc + Number(a.amount.toFixed(2)), 0);
    expect(total.toFixed(2)).toBe("1000.00");
    expect(allocations[1].amount.toFixed(2)).toBe(allocations[2].amount.toFixed(2));
  });

  it("utilise le mois de facture sans période exploitable", () => {
    const { allocations } = allocateInvoice(
      invoice({ periodStartDate: null, periodEndDate: null, invoiceDate: "2026-05-12" }),
    );
    expect(allocations).toHaveLength(1);
    expect(allocations[0].month).toBe("2026-05");
  });
});

describe("dérivation des mois réels", () => {
  it("sépare deux clients partageant le même projet et le même produit", () => {
    const actuals = derive(
      [invoice({ endCustomer: "Client A" }), invoice({ endCustomer: "Client B" })],
      { closingMonth: "2026-01", fromMonth: "2026-01" },
    );
    expect(actuals.licensing).toHaveLength(2);
    expect(actuals.licensing.map((line) => line.values.get("2026-01")?.toFixed(2))).toEqual([
      "1000.00",
      "1000.00",
    ]);
  });
  const invoices = [
    // Annuel payé d'avance : 12 000 € sur 2026 → 1 000 €/mois.
    invoice({
      invoiceId: "A",
      baseAmountExVat: "12000.00",
      periodStartDate: "2026-01-01",
      periodEndDate: "2026-12-31",
      revenueSubCategory: "License Enterprise",
    }),
    // Mensuel : deux factures, casse et accents différents sur le produit.
    invoice({ invoiceId: "B1", longCode: "SU-BETA", endCustomer: "Bêta", revenueSubCategory: "Support" }),
    invoice({
      invoiceId: "B2",
      longCode: "su-beta",
      endCustomer: "Bêta",
      revenueSubCategory: "SUPPORT",
      periodStartDate: "2026-02-01",
      periodEndDate: "2026-02-28",
      baseAmountExVat: "1200.00",
    }),
    invoice({
      invoiceId: "PS",
      revenueCategory: "Professional Services",
      revenueSubCategory: "Conseil",
      longCode: "PS-ACME",
    }),
    invoice({ invoiceId: "HW", revenueCategory: "Hardware" }),
    invoice({ invoiceId: "NC", longCode: null, shortCode: null }),
  ];

  it("agrège par code + produit normalisés et coupe à la clôture", () => {
    const actuals = derive(invoices, { closingMonth: "2026-03", fromMonth: "2025-12" });
    expect(actuals.licensing).toHaveLength(2);
    const annual = actuals.licensing.find((l) => l.projectCode === "SU-ACME-01");
    expect([...(annual?.values.keys() ?? [])]).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(annual?.values.get("2026-02")?.toFixed(2)).toBe("1000.00");
    expect(annual?.frequency).toBe("Annual");
    expect(annual?.vatPercent).toBe("20");
    const beta = actuals.licensing.find((l) => l.client === "Bêta");
    expect(beta?.values.get("2026-02")?.toFixed(2)).toBe("1200.00");
    expect(beta?.frequency).toBe("Monthly");
    expect(actuals.ps).toHaveLength(1);
    expect(actuals.report.ignoredOther).toBe(1);
    expect(actuals.report.ignoredWithoutCode).toBe(1);
  });

  it("garde un MRR négatif (avoir) tel quel, comme la somme DAX, et le signale", () => {
    const actuals = derive([invoice({ baseAmountExVat: "-50.00" })], {
      closingMonth: "2026-03",
      fromMonth: "2025-12",
    });
    expect(actuals.licensing[0].values.get("2026-01")?.toFixed(2)).toBe("-50.00");
    expect(actuals.report.negativeMonths).toBe(1);
  });

  it("initialise BC et SF avec une prévision à plat", () => {
    const horizon = defaultHorizon("2026-03");
    expect(horizon).toEqual({ start: "2025-12", end: "2027-12" });
    const actuals = derive(invoices, { closingMonth: "2026-03", fromMonth: horizon.start });
    const content = contentFromActuals(actuals, DEFAULT_SCENARIOS, horizon);
    expect(content.lines.filter((l) => l.scenarioKey === "BC")).toHaveLength(2);
    const annual = content.lines.find((l) => l.scenarioKey === "SF" && l.projectCode === "SU-ACME-01");
    expect(annual?.values["2027-12"]).toBe("1000.00");
    const beta = content.lines.find((l) => l.projectCode.toLowerCase() === "su-beta");
    // Pas de facture en mars : MRR réel nul, la prévision part de zéro.
    expect(beta?.values["2026-03"]).toBeUndefined();
    expect(beta?.values["2026-04"]).toBeUndefined();
    expect(content.ps.filter((p) => p.scenarioKey === "BC")).toHaveLength(1);
  });

  it("aligne un import sur les factures sans toucher la prévision", () => {
    const horizon = { start: "2025-12", end: "2026-06" };
    const content: MrrContent = {
      horizon,
      scenarios: [{ key: "BC", code: "BC", label: "Board" }],
      lines: [
        {
          scenarioKey: "BC",
          client: "ACME",
          projectCode: "SU-ACME-01",
          product: "License enterprise",
          frequency: "Annual",
          vatPercent: null,
          origin: "import",
          values: { "2026-01": "900.00", "2026-02": "900.00", "2026-03": "900.00", "2026-04": "1500.00" },
        },
        {
          scenarioKey: "BC",
          client: "Fantôme",
          projectCode: "SU-GHOST",
          product: "Licence",
          frequency: "Monthly",
          vatPercent: null,
          origin: "import",
          values: { "2026-02": "10.00", "2026-05": "10.00" },
        },
      ],
      ps: [
        {
          scenarioKey: "BC",
          client: "ACME",
          projectCode: "PS-X",
          product: "Conseil",
          month: "2026-02",
          amount: "5.00",
          vatPercent: null,
          source: "import",
          sourceSheet: null,
          sourceCell: null,
        },
      ],
    };
    const actuals = derive(invoices, { closingMonth: "2026-03", fromMonth: horizon.start });
    const { content: aligned, report } = alignActuals(content, actuals);
    const acme = aligned.lines.find((l) => l.projectCode === "SU-ACME-01");
    expect(acme?.values["2026-02"]).toBe("1000.00");
    expect(acme?.values["2026-04"]).toBe("1500.00");
    const ghost = aligned.lines.find((l) => l.projectCode === "SU-GHOST");
    expect(ghost?.values["2026-02"]).toBeUndefined();
    expect(ghost?.values["2026-05"]).toBe("10.00");
    expect(report.addedLines).toBe(1);
    expect(aligned.ps.map((p) => p.projectCode)).toEqual(["PS-ACME"]);
  });

  it("recadre un contenu sur l'horizon d'une clôture suivante", () => {
    const content: MrrContent = {
      horizon: { start: "2025-12", end: "2026-12" },
      scenarios: [{ key: "BC", code: "BC", label: "Board" }],
      lines: [
        {
          scenarioKey: "BC",
          client: "A",
          projectCode: "P",
          product: "L",
          frequency: "Monthly",
          vatPercent: null,
          origin: "manual",
          values: { "2025-12": "5.00", "2026-12": "7.00" },
        },
      ],
      ps: [],
    };
    const reframed = reframeContent(content, { start: "2026-12", end: "2027-03" });
    expect(reframed.lines[0].values).toEqual({
      "2026-12": "7.00",
      "2027-01": "7.00",
      "2027-02": "7.00",
      "2027-03": "7.00",
    });
  });
});
