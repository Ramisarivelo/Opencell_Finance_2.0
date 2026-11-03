import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { withReferentialVat } from "@/modules/cutoff/core/vat";
import { buildReferentialCatalog } from "./catalog";
import { customerGaps } from "./completeness";
import { findDuplicateGroups } from "./duplicates";
import { COLUMN_HEADERS, customersToRows, parseCustomerRows } from "./excel";
import { compactKey, customerKey, lineKeyOf } from "./keys";
import { mergeCompletions, projectReferential } from "./projection";
import { seedFromCompletions, seedFromFacts, seedFromMrr } from "./seed";
import type { BillingLine, Customer } from "./types";
import { mrrVatPercent, parseVatRate, sameVatRate, vatPercent } from "./vat";

describe("TVA", () => {
  it("normalise les saisies en ratio décimal", () => {
    expect(parseVatRate("20")).toBe("0.2");
    expect(parseVatRate("20 %")).toBe("0.2");
    expect(parseVatRate("20,0")).toBe("0.2");
    expect(parseVatRate("0.2")).toBe("0.2");
    expect(parseVatRate(0.055)).toBe("0.055");
    expect(parseVatRate("0")).toBe("0");
    expect(parseVatRate("")).toBeNull();
    expect(parseVatRate("abc")).toBeNull();
    expect(parseVatRate("150")).toBeNull();
    expect(parseVatRate("-5")).toBeNull();
  });
  it("convertit pour le module MRR (0 et 20 seulement)", () => {
    expect(mrrVatPercent("0.200000")).toBe("20");
    expect(mrrVatPercent("0")).toBe("0");
    expect(mrrVatPercent("0.055")).toBeNull();
    expect(vatPercent("0.055")).toBe("5.5");
    expect(sameVatRate("0.2", "0.200000")).toBe(true);
    expect(sameVatRate("0.2", "0.1")).toBe(false);
  });
});

describe("clés", () => {
  it("rapproche sans accents ni casse, et repère les formes juridiques", () => {
    expect(customerKey("Société Générale")).toBe("societe generale");
    expect(compactKey("ACME S.A.S.")).toBe("acme");
    expect(compactKey("Groupe Acme")).toBe("acme");
    expect(compactKey("SAS")).toBe("sas");
    expect(lineKeyOf("LIC-1 ", "Licence")).toBe("lic 1|licence");
  });
  it("détecte les doublons probables", () => {
    const groups = findDuplicateGroups([
      { id: "1", name: "Acme SAS" },
      { id: "2", name: "ACME" },
      { id: "3", name: "Beta" },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].map((c) => c.id)).toEqual(["2", "1"]);
  });
});

function line(over: Partial<BillingLine> = {}): BillingLine {
  return {
    id: "l1",
    customerId: "c1",
    kind: "mrr",
    projectCode: "LIC-1",
    projectName: null,
    product: "Licence",
    frequency: "Quarterly",
    vatRate: null,
    firstBillingDate: "2026-01-15",
    paymentDelayDays: null,
    revenueCategory: null,
    dealStatus: null,
    status: "active",
    notes: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    updatedBy: "a@x",
    ...over,
  };
}
function customer(over: Partial<Customer> = {}): Customer {
  return {
    id: "c1",
    name: "Acme",
    status: "active",
    billableCustomerId: null,
    billableCustomerName: null,
    country: null,
    shortCode: null,
    groupName: null,
    currency: "EUR",
    vatRate: "0.2",
    vatRegime: null,
    paymentDelayDays: 45,
    pennylaneCustomerId: null,
    notes: null,
    aliases: [{ id: "a1", alias: "ACME SAS", source: "manual" }],
    lines: [line()],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    updatedBy: "a@x",
    ...over,
  };
}

describe("incomplétude", () => {
  it("signale TVA, périodicité, première facturation et code projet", () => {
    expect(customerGaps(customer())).toEqual([]);
    expect(customerGaps(customer({ vatRate: null }))).toEqual(["vat"]);
    const gaps = customerGaps(
      customer({ lines: [line({ frequency: null, firstBillingDate: null, projectCode: "" })] }),
    );
    expect(gaps.sort()).toEqual(["firstBilling", "frequency", "projectCode"]);
    expect(customerGaps(customer({ status: "inactive", vatRate: null }))).toEqual([]);
    expect(customerGaps(customer({ vatRate: null, lines: [line({ vatRate: "0.2" })] }))).toEqual([]);
  });
});

describe("projection vers la facturation", () => {
  it("produit une entrée client et une entrée par code projet, pour le nom et ses alias", () => {
    const out = projectReferential([
      customer({ billableCustomerName: "Acme Holding", lines: [line({ vatRate: "0" })] }),
    ]);
    expect(Object.keys(out).sort()).toEqual(["lic 1|acme", "lic 1|acme sas", "|acme", "|acme sas"].sort());
    const entry = out["lic 1|acme"];
    expect(entry.referential).toBe(true);
    expect(entry.values).toEqual({
      billableCustomer: "Acme Holding",
      vatRate: "0",
      paymentDelayDays: 45,
      revenueSubCategory: "Licence",
      billingMode: "Quarterly",
      anchorDate: "2026-01-15",
    });
    expect(out["|acme"].values).toEqual({
      billableCustomer: "Acme Holding",
      vatRate: "0.2",
      paymentDelayDays: 45,
    });
  });
  it("ne reprend pas les lignes terminées et omet le produit s'il y en a plusieurs", () => {
    const out = projectReferential([
      customer({
        lines: [
          line({ id: "a", product: "A" }),
          line({ id: "b", product: "B", firstBillingDate: "2026-03-01" }),
          line({ id: "c", projectCode: "OLD", status: "ended" }),
        ],
      }),
    ]);
    expect(out["lic 1|acme"].values.revenueSubCategory).toBeUndefined();
    expect(out["lic 1|acme"].values.anchorDate).toBe("2026-01-15");
    expect(out["old|acme"]).toBeUndefined();
  });
  it("reprend la TVA et le délai de l'entité facturée à défaut des siens", () => {
    const holding = customer({
      id: "h",
      name: "Holding",
      vatRate: "0",
      paymentDelayDays: 60,
      aliases: [],
      lines: [],
    });
    const own = customer({
      billableCustomerId: "h",
      vatRate: null,
      paymentDelayDays: null,
      lines: [line({ vatRate: null })],
    });
    const out = projectReferential([holding, own]);
    expect(out["lic 1|acme"].values).toMatchObject({ vatRate: "0", paymentDelayDays: 60 });
  });
  it("le référentiel prime sur les compléments historiques, champ par champ", () => {
    const referential = projectReferential([customer()]);
    const merged = mergeCompletions(
      {
        "lic 1|acme": {
          key: "lic 1|acme",
          projectCode: "LIC-1",
          customer: "Acme",
          values: { vatRate: "0", dealStatus: "Signed" },
          updatedAt: "2025-01-01T00:00:00.000Z",
          updatedBy: "old",
        },
        "x|y": {
          key: "x|y",
          projectCode: "X",
          customer: "Y",
          values: { vatRate: "0" },
          updatedAt: "",
          updatedBy: "",
        },
      },
      referential,
    );
    expect(merged["lic 1|acme"].values).toMatchObject({ vatRate: "0.2", dealStatus: "Signed" });
    expect(merged["x|y"].referential).toBeUndefined();
  });
});

const fact = (over: Partial<FactRevenueLine>): FactRevenueLine => ({
  invoiceId: "F1",
  invoiceLineId: "1",
  endCustomer: "Acme",
  billableCustomer: "Acme Holding",
  shortCode: null,
  longCode: "LIC-1",
  project: "Projet A",
  revenueCategory: "Licensing",
  revenueSubCategory: "Licence",
  vatRate: "0.2",
  invoiceDate: "2026-01-20",
  accrualDate: null,
  periodStartDate: "2026-01-01",
  periodEndDate: "2026-03-31",
  dueDate: null,
  datePaid: null,
  paymentTerms: null,
  paymentStatus: null,
  baseAmountExVat: "300",
  amountVat: null,
  amountIncVat: null,
  currency: "EUR",
  dealStatus: "Signed",
  salesStatus: null,
  scenario: null,
  source: "Pennylane",
  period: null,
  transType: "Invoice",
  ...over,
});

describe("amorçage", () => {
  it("depuis les factures : client, client facturé, TVA, ligne et première facturation", () => {
    const batch = seedFromFacts(
      [
        fact({}),
        fact({
          invoiceId: "F0",
          invoiceDate: "2025-10-20",
          periodStartDate: "2025-10-01",
          periodEndDate: "2025-12-31",
        }),
        fact({ invoiceId: "F9", transType: "Accrual", periodStartDate: "2020-01-01" }),
      ],
      "2026-06-01",
    );
    expect(batch.source).toBe("fact_revenue");
    const [acme] = batch.customers;
    expect(acme).toMatchObject({ name: "Acme", billableName: "Acme Holding", vatRate: "0.2" });
    expect(acme.lines).toHaveLength(1);
    expect(acme.lines[0]).toMatchObject({
      kind: "mrr",
      projectCode: "LIC-1",
      product: "Licence",
      frequency: "Quarterly",
      firstBillingDate: "2025-10-01",
    });
  });
  it("depuis le MRR : TVA en ratio, date de début = première facturation", () => {
    const batch = seedFromMrr([
      {
        client: "Beta",
        projectCode: "B-1",
        projectName: null,
        product: "Licence",
        frequency: "Annual",
        vatPercent: "20",
        startDate: "2026-02-01",
        kind: "mrr",
      },
      {
        client: "Beta",
        projectCode: null,
        projectName: null,
        product: "Intégration",
        frequency: null,
        vatPercent: null,
        startDate: null,
        kind: "ps",
      },
    ]);
    expect(batch.customers[0].lines[0]).toMatchObject({
      vatRate: "0.2",
      firstBillingDate: "2026-02-01",
      frequency: "Annual",
    });
    expect(batch.customers[0].lines[1]).toMatchObject({ kind: "ps", frequency: null });
  });
  it("depuis les compléments historiques", () => {
    const batch = seedFromCompletions([
      {
        customer: "Gamma",
        projectCode: "G-1",
        values: {
          vatRate: "0",
          billingMode: "Monthly",
          anchorDate: "2026-04-01",
          billableCustomer: "Gamma Group",
        },
      },
    ]);
    expect(batch.customers[0]).toMatchObject({ vatRate: "0", billableName: "Gamma Group" });
    expect(batch.customers[0].lines[0]).toMatchObject({
      frequency: "Monthly",
      firstBillingDate: "2026-04-01",
    });
  });
});

describe("classeur Excel", () => {
  it("reconnaît les en-têtes français et anglais et regroupe par client", () => {
    const parsed = parseCustomerRows([
      ["Rapport clients"],
      [
        "Raison sociale",
        "Billable customer",
        "Taux de TVA",
        "Statut",
        "Code",
        "Produit",
        "Périodicité",
        "Start date",
        "Alias",
      ],
      [
        "Acme",
        "Acme Holding",
        "20 %",
        "Actif",
        "LIC-1",
        "Licence",
        "Trimestriel",
        new Date(Date.UTC(2026, 0, 15)),
        "ACME SAS; Acme France",
      ],
      ["Acme", null, null, null, "SRV-1", "Services", "annual", "15/02/2026", null],
      ["Beta", null, "0,0", "prospect", null, null, null, null, null],
    ]);
    expect(parsed.problems).toEqual([]);
    expect(parsed.rows).toBe(3);
    expect(parsed.batch.customers).toHaveLength(2);
    const [acme, beta] = parsed.batch.customers;
    expect(acme).toMatchObject({
      billableName: "Acme Holding",
      vatRate: "0.2",
      status: "active",
      aliases: ["ACME SAS", "Acme France"],
    });
    expect(acme.lines.map((l) => [l.projectCode, l.frequency, l.firstBillingDate])).toEqual([
      ["LIC-1", "Quarterly", "2026-01-15"],
      ["SRV-1", "Annual", "2026-02-15"],
    ]);
    expect(beta).toMatchObject({ vatRate: "0", status: "prospect" });
    expect(beta.lines).toEqual([]);
  });
  it("signale les valeurs illisibles ligne par ligne", () => {
    const parsed = parseCustomerRows([
      ["Client", "TVA", "Périodicité", "Première facturation", "Code projet"],
      ["Acme", "abc", "tous les jours", "pas une date", "LIC-1"],
    ]);
    expect(parsed.problems.map((p) => p.row)).toEqual([2, 2, 2]);
  });
  it("refuse un classeur sans colonne Client", () => {
    const parsed = parseCustomerRows([["Nom du truc"], ["x"]]);
    expect(parsed.batch.customers).toEqual([]);
    expect(parsed.problems).toHaveLength(1);
  });
  it("l'export est relisible par l'import", () => {
    const rows = customersToRows([
      customer({ billableCustomerName: "Acme Holding", lines: [line({ vatRate: "0" })] }),
    ]);
    expect(rows[0]).toContain(COLUMN_HEADERS.client);
    const parsed = parseCustomerRows(rows);
    expect(parsed.problems).toEqual([]);
    const [acme] = parsed.batch.customers;
    expect(acme).toMatchObject({
      name: "Acme",
      billableName: "Acme Holding",
      vatRate: "0.2",
      paymentDelayDays: 45,
    });
    expect(acme.lines[0]).toMatchObject({
      projectCode: "LIC-1",
      vatRate: "0",
      firstBillingDate: "2026-01-15",
    });
  });
});

describe("TVA du cut-off", () => {
  it("les factures priment ; la base clients ne comble que les clients sans facture", () => {
    const vat = withReferentialVat(
      { acme: { rate: "0.2", name: "Acme", invoiceDate: "2026-01-01", invoiceId: "F1" } },
      [
        { name: "ACME", rate: "0" },
        { name: "Nouveau client", rate: "0.055" },
        { name: "Illisible", rate: "abc" },
      ],
    );
    expect(vat.acme.rate).toBe("0.2");
    expect(vat["nouveau client"]).toMatchObject({ rate: "0.055", invoiceId: null });
    expect(vat.illisible).toBeUndefined();
  });
});

describe("catalogue pour le module MRR", () => {
  it("propose clients, lignes MRR avec produit, TVA 0/20 et première facturation", () => {
    const catalog = buildReferentialCatalog([
      customer({
        lines: [line({ id: "a" }), line({ id: "b", product: "", projectCode: "LIC-2", kind: "ps" })],
      }),
      customer({ id: "c2", name: "Ancien", status: "inactive" }),
      customer({ id: "c3", name: "Spécial", vatRate: "0.055", lines: [line({ id: "d", customerId: "c3" })] }),
    ]);
    expect(catalog.clients).toEqual(["Acme", "Spécial"]);
    expect(catalog.items).toEqual([
      {
        client: "Acme",
        projectCode: "LIC-1",
        projectName: null,
        product: "Licence",
        frequency: "Quarterly",
        vatPercent: "20",
        startDate: "2026-01-15",
      },
      expect.objectContaining({ client: "Spécial", vatPercent: null }),
    ]);
    expect(catalog.projects.map((p) => p.projectCode)).toEqual(["LIC-1", "LIC-2", "LIC-1"]);
  });
});
