import { describe, expect, it } from "vitest";
import { withReferentialVat } from "@/modules/cutoff/core/vat";
import { buildReferentialCatalog } from "./catalog";
import { baseCodeOf, invoiceCodeOf, invoicePrefix, kindOfCode, shortCodeOf, trigramOf } from "./codes";
import { billableGaps, lineGaps } from "./completeness";
import { findDuplicateGroups } from "./duplicates";
import { COLUMN_HEADERS, parseFlatRows, referentialToRows } from "./excel";
import { compactKey, customerKey, lineKeyOf } from "./keys";
import { mergeCompletions, projectReferential, referentialVat } from "./projection";
import type { BillRecord, EndRecord, LineRecord, ReferentialRows } from "./records";
import { mrrVatPercent, parseVatRate, sameVatRate, vatPercent } from "./vat";
import { buildBillableSummaries, buildEndSummaries, buildLineRows, filterLineRows } from "./views";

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

describe("codes de facturation", () => {
  it("lit le préfixe SU / PS, le trigramme et le code court", () => {
    expect(invoicePrefix("SUIDF-FR-XXX")).toBe("SU");
    expect(invoicePrefix("psidf-fr-xxx")).toBe("PS");
    expect(invoicePrefix("NABEN-FR-XXX")).toBeNull();
    expect(invoicePrefix("IDF-FR-XXX")).toBeNull();
    expect(kindOfCode("SUIDF-FR-XXX")).toBe("mrr");
    expect(kindOfCode("PSIDF-FR-XXX")).toBe("ps");
    expect(kindOfCode("XFAFR")).toBeNull();
    expect(baseCodeOf("SUIDF-FR-XXX")).toBe("IDF-FR-XXX");
    expect(baseCodeOf("IDF-FR-XXX")).toBe("IDF-FR-XXX");
    expect(shortCodeOf("SUIDF-FR-XXX")).toBe("SUIDF");
    expect(trigramOf("SUIDF-FR-XXX")).toBe("IDF");
    expect(trigramOf("WOR-FR-BMP")).toBe("WOR");
    expect(invoiceCodeOf("IDF-FR-XXX", "mrr")).toBe("SUIDF-FR-XXX");
    expect(invoiceCodeOf("IDF-FR-XXX", "ps")).toBe("PSIDF-FR-XXX");
    expect(invoiceCodeOf("SUIDF-FR-XXX", "mrr")).toBe("SUIDF-FR-XXX");
  });

  it("un trigramme qui commence par PS ou SU (Stellantis : PSA) n'est pas pris pour un préfixe de facture", () => {
    // Code de base : trigramme PSA, pas un code PS.
    expect(invoicePrefix("PSA-FR-001")).toBeNull();
    expect(invoicePrefix("SUN-FR-001")).toBeNull();
    expect(kindOfCode("PSA-FR-001")).toBeNull();
    expect(baseCodeOf("PSA-FR-001")).toBe("PSA-FR-001");
    expect(trigramOf("PSA-FR-001")).toBe("PSA");
    expect(invoiceCodeOf("PSA-FR-001", "mrr")).toBe("SUPSA-FR-001");
    expect(invoiceCodeOf("PSA-FR-001", "ps")).toBe("PSPSA-FR-001");
    // Codes de facture du même client.
    expect(kindOfCode("SUPSA-FR-001")).toBe("mrr");
    expect(kindOfCode("PSPSA-FR-001")).toBe("ps");
    expect(baseCodeOf("SUPSA-FR-001")).toBe("PSA-FR-001");
    expect(trigramOf("SUPSA-FR-001")).toBe("PSA");
    expect(trigramOf("PSPSA-FR-001")).toBe("PSA");
    expect(invoiceCodeOf("SUPSA-FR-001", "mrr")).toBe("SUPSA-FR-001");
  });
});

describe("clés", () => {
  it("rapproche sans accents ni casse, et repère les formes juridiques", () => {
    expect(customerKey("Société Générale")).toBe("societe generale");
    expect(compactKey("ACME S.A.S.")).toBe("acme");
    expect(compactKey("Groupe Acme")).toBe("acme");
    expect(lineKeyOf("SUIDF-FR-XXX", "Licence")).toBe("suidf fr xxx|licence");
  });
  it("détecte les doublons probables (même sans espace)", () => {
    const groups = findDuplicateGroups([
      { id: "1", name: "Acme SAS" },
      { id: "2", name: "ACME" },
      { id: "3", name: "Bpifrance" },
      { id: "4", name: "BPI FRANCE" },
      { id: "5", name: "Beta" },
    ]);
    expect(groups.map((g) => g.map((c) => c.id))).toEqual([
      ["2", "1"],
      ["4", "3"],
    ]);
  });
});

// ------------------------------------------------------------------------------ fixtures

const T0 = "2026-01-01T00:00:00.000Z";
const end = (over: Partial<EndRecord> = {}): EndRecord => ({
  id: "e1",
  name: "IDFm",
  status: "active",
  shortCode: "IDF",
  groupName: null,
  country: "FR",
  billableId: "b1",
  notes: null,
  aliases: [{ id: "a1", alias: "WORLDLINE FRANCE SAS", source: "excel" }],
  createdAt: T0,
  updatedAt: T0,
  updatedBy: "me",
  ...over,
});
const bill = (over: Partial<BillRecord> = {}): BillRecord => ({
  id: "b1",
  name: "Worldline",
  legalName: "WORLDLINE FRANCE SAS",
  status: "active",
  pennylaneId: "111936319",
  country: "FR",
  city: null,
  currency: "EUR",
  vatRate: "0.2",
  vatRegime: null,
  delay: 60,
  notes: null,
  aliases: [],
  createdAt: T0,
  updatedAt: T0,
  updatedBy: "me",
  ...over,
});
const line = (over: Partial<LineRecord> = {}): LineRecord => ({
  id: "l1",
  endId: "e1",
  billableId: null,
  kind: "mrr",
  longCode: "SUIDF-FR-XXX",
  projectCode: "IDF-FR-XXX",
  projectName: "NA",
  product: "Licence",
  frequency: "Quarterly",
  firstBillingDate: "2026-01-15",
  firstBillingSource: "manual",
  vatRate: null,
  delay: null,
  revenueCategory: null,
  dealStatus: null,
  status: "active",
  notes: null,
  updatedAt: T0,
  updatedBy: "me",
  ...over,
});
const rows = (over: Partial<ReferentialRows> = {}): ReferentialRows => ({
  ends: [end()],
  billables: [bill()],
  lines: [line()],
  ...over,
});

describe("manques", () => {
  const ok = {
    kind: "mrr" as const,
    status: "active" as const,
    hasBillable: true,
    effectiveVatRate: "0.2",
    frequency: "Monthly",
    firstBillingDate: "2026-01-01",
  };
  it("signale client facturé, TVA, périodicité et première facturation des lignes MRR actives", () => {
    expect(lineGaps(ok)).toEqual([]);
    expect(
      lineGaps({
        ...ok,
        hasBillable: false,
        effectiveVatRate: null,
        frequency: null,
        firstBillingDate: null,
      }),
    ).toEqual(["billable", "vat", "frequency", "firstBilling"]);
  });
  it("les PS n'ont ni périodicité ni première facturation à renseigner ; une ligne terminée n'est pas contrôlée", () => {
    expect(lineGaps({ ...ok, kind: "ps", frequency: null, firstBillingDate: null })).toEqual([]);
    expect(lineGaps({ ...ok, status: "ended", effectiveVatRate: null })).toEqual([]);
    expect(billableGaps({ vatRate: null })).toEqual(["vat"]);
  });
});

describe("vues : valeurs effectives", () => {
  it("une ligne hérite TVA, délai et client facturé du client final puis du client facturé", () => {
    const [row] = buildLineRows(rows());
    expect(row).toMatchObject({
      endCustomerName: "IDFm",
      effectiveBillableName: "Worldline",
      billableCustomerId: null,
      effectiveVatRate: "0.2",
      effectiveDelayDays: 60,
      shortCode: "SUIDF",
      gaps: [],
    });
  });
  it("la surcharge de la ligne l'emporte", () => {
    const [row] = buildLineRows(
      rows({
        billables: [bill(), bill({ id: "b2", name: "Autre", vatRate: "0", delay: 30 })],
        lines: [line({ billableId: "b2", vatRate: "0.055", delay: 10 })],
      }),
    );
    expect(row).toMatchObject({
      billableCustomerId: "b2",
      effectiveBillableName: "Autre",
      effectiveVatRate: "0.055",
      effectiveDelayDays: 10,
    });
  });
  it("une ligne sans client facturé ni TVA est à compléter", () => {
    const [row] = buildLineRows(
      rows({ ends: [end({ billableId: null })], lines: [line({ frequency: null, firstBillingDate: null })] }),
    );
    expect(row.gaps).toEqual(["billable", "vat", "frequency", "firstBilling"]);
  });
  it("résume les clients finaux (codes, lignes, manques) et les clients facturés (clients finaux facturés)", () => {
    const data = rows({
      ends: [end(), end({ id: "e2", name: "Worldline", shortCode: "WOR", aliases: [] })],
      lines: [
        line(),
        line({ id: "l2", kind: "ps", longCode: "PSIDF-FR-XXX", frequency: null, firstBillingDate: null }),
        line({ id: "l3", endId: "e2", longCode: "SUWOR-FR-BMP", frequency: null }),
      ],
    });
    const lineRows = buildLineRows(data);
    const ends = buildEndSummaries(data, lineRows);
    expect(ends.find((e) => e.name === "IDFm")).toMatchObject({
      mrrLines: 1,
      psLines: 1,
      codes: ["PSIDF", "SUIDF"],
      gapLines: 0,
      billableName: "Worldline",
    });
    expect(ends.find((e) => e.name === "Worldline")?.gapLines).toBe(1);
    const [b] = buildBillableSummaries(data, lineRows);
    expect(b.endCustomerNames).toEqual(["IDFm", "Worldline"]);
    expect(b.lineCount).toBe(3);
  });
  it("filtre et pagine les lignes", () => {
    const data = rows({
      lines: [
        line(),
        line({ id: "l2", kind: "ps", longCode: "PSIDF-FR-XXX", product: "Intégration" }),
        line({ id: "l3", longCode: "SUIDF-FR-YYY", product: "Support", frequency: null, status: "ended" }),
      ],
    });
    const all = buildLineRows(data);
    expect(filterLineRows(all, {}).total).toBe(3);
    expect(filterLineRows(all, { kind: "ps" }).rows.map((r) => r.id)).toEqual(["l2"]);
    expect(filterLineRows(all, { status: "ended" }).rows.map((r) => r.id)).toEqual(["l3"]);
    expect(filterLineRows(all, { search: "WORLDLINE" }).total).toBe(3);
    expect(filterLineRows(all, { search: "integration" }).total).toBe(1);
    expect(filterLineRows(all, { gap: "frequency" }).total).toBe(0);
    expect(filterLineRows(all, { limit: 2, offset: 2 })).toMatchObject({ total: 3, offset: 2 });
  });
});

describe("projection vers la facturation", () => {
  it("une entrée par nom, alias et code seul, avec le client facturé, la TVA, le délai et l'ancre saisie", () => {
    const out = projectReferential(rows());
    expect(Object.keys(out).sort()).toEqual(
      [
        "suidf fr xxx|idfm",
        "suidf fr xxx|worldline france sas",
        "suidf fr xxx|",
        "idf fr xxx|",
        "|idfm",
        "|worldline france sas",
      ].sort(),
    );
    expect(out["suidf fr xxx|idfm"].values).toEqual({
      billableCustomer: "Worldline",
      vatRate: "0.2",
      paymentDelayDays: 60,
      revenueSubCategory: "Licence",
      billingMode: "Quarterly",
      anchorDate: "2026-01-15",
    });
    expect(out["suidf fr xxx|"].referential).toBe(true);
    expect(out["|idfm"].values).toEqual({
      billableCustomer: "Worldline",
      vatRate: "0.2",
      paymentDelayDays: 60,
    });
  });
  it("une première facturation observée dans les factures n'est pas reprise comme ancre", () => {
    const out = projectReferential(rows({ lines: [line({ firstBillingSource: "invoice" })] }));
    expect(out["suidf fr xxx|idfm"].values.anchorDate).toBeUndefined();
    expect(out["suidf fr xxx|idfm"].values.billingMode).toBe("Quarterly");
  });
  it("la TVA et le client facturé de la ligne l'emportent ; les lignes terminées ne sont pas reprises", () => {
    const data = rows({
      billables: [bill(), bill({ id: "b2", name: "Autre", vatRate: "0" })],
      lines: [
        line({ billableId: "b2", vatRate: "0.055" }),
        line({ id: "l2", longCode: "SUOLD-FR-XXX", status: "ended" }),
      ],
    });
    const out = projectReferential(data);
    expect(out["suidf fr xxx|"].values).toMatchObject({ billableCustomer: "Autre", vatRate: "0.055" });
    expect(out["suold fr xxx|"]).toBeUndefined();
  });
  it("plusieurs produits sur un code : la sous-catégorie est omise ; le code projet de base pointe vers la ligne MRR d'abord", () => {
    const out = projectReferential(
      rows({
        lines: [
          line({ id: "a", product: "A" }),
          line({ id: "b", product: "B", firstBillingDate: "2026-03-01" }),
          line({
            id: "c",
            kind: "ps",
            longCode: "PSIDF-FR-XXX",
            product: "Services",
            frequency: null,
            firstBillingDate: null,
          }),
        ],
      }),
    );
    expect(out["suidf fr xxx|"].values.revenueSubCategory).toBeUndefined();
    expect(out["idf fr xxx|"].values.billingMode).toBe("Quarterly");
    expect(out["psidf fr xxx|"].values.revenueSubCategory).toBe("Services");
  });
  it("la base prime sur les compléments historiques, champ par champ", () => {
    const merged = mergeCompletions(
      {
        "suidf fr xxx|idfm": {
          key: "suidf fr xxx|idfm",
          projectCode: "SUIDF-FR-XXX",
          customer: "IDFm",
          values: { vatRate: "0", dealStatus: "Signed" },
          updatedAt: "",
          updatedBy: "",
        },
      },
      projectReferential(rows()),
    );
    expect(merged["suidf fr xxx|idfm"].values).toMatchObject({ vatRate: "0.2", dealStatus: "Signed" });
  });
  it("TVA du cut-off : un taux par nom (client facturé, dénomination légale, alias, clients finaux)", () => {
    const names = referentialVat(rows()).map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(["Worldline", "WORLDLINE FRANCE SAS", "IDFm"]));
    const vat = withReferentialVat(
      { idfm: { rate: "0", name: "IDFm", invoiceDate: "2026-01-01", invoiceId: "F1" } },
      referentialVat(rows()),
    );
    expect(vat.idfm.rate).toBe("0");
    expect(vat["worldline france sas"].rate).toBe("0.2");
  });
});

describe("catalogue pour le module MRR", () => {
  it("propose clients finaux et lignes MRR avec produit (code long, TVA 0/20, première facturation)", () => {
    const catalog = buildReferentialCatalog(
      rows({
        ends: [end(), end({ id: "e2", name: "Ancien", status: "inactive", aliases: [] })],
        lines: [
          line(),
          line({ id: "l2", kind: "ps", longCode: "PSIDF-FR-XXX", product: "" }),
          line({ id: "l3", endId: "e2", longCode: "SUOLD-FR-XXX" }),
        ],
      }),
    );
    expect(catalog.clients).toEqual(["IDFm"]);
    expect(catalog.items).toEqual([
      {
        client: "IDFm",
        projectCode: "SUIDF-FR-XXX",
        projectName: "NA",
        product: "Licence",
        frequency: "Quarterly",
        vatPercent: "20",
        startDate: "2026-01-15",
      },
    ]);
    expect(catalog.projects.map((p) => p.projectCode)).toEqual(["SUIDF-FR-XXX", "PSIDF-FR-XXX"]);
  });
});

describe("classeur Excel à plat", () => {
  it("lit clients finaux, clients facturés et lignes, en-têtes français ou anglais", () => {
    const parsed = parseFlatRows([
      ["Rapport"],
      [
        "End customer",
        "Short code",
        "Billable customer",
        "Pennylane ID",
        "TVA",
        "Code long",
        "Produit",
        "Périodicité",
        "Première facturation",
        "Alias",
      ],
      [
        "IDFm",
        "idf",
        "Worldline",
        111936319,
        "20 %",
        "SUIDF-FR-XXX",
        "Licence",
        "Trimestriel",
        new Date(Date.UTC(2026, 0, 15)),
        "Worldline France Sas",
      ],
      ["IDFm", null, "Worldline", null, null, "PSIDF-FR-XXX", "Intégration", null, null, null],
      ["Beta", null, null, null, null, null, null, null, null, null],
      [null, null, "Orphelin", 5, "0", null, null, null, null, null],
    ]);
    expect(parsed.problems).toEqual([]);
    expect(parsed.seed.endCustomers.map((e) => e.name)).toEqual(["IDFm", "Beta"]);
    expect(parsed.seed.endCustomers[0]).toMatchObject({ shortCode: "idf", billable: "Worldline" });
    expect(parsed.seed.endCustomers[0].aliases).toEqual([{ alias: "Worldline France Sas", source: "excel" }]);
    expect(parsed.seed.billables.map((b) => [b.name, b.vatRate, b.pennylaneCustomerId])).toEqual([
      ["Worldline", "0.2", "111936319"],
      ["Orphelin", "0", "5"],
    ]);
    expect(parsed.seed.lines.map((l) => [l.kind, l.longCode, l.frequency, l.firstBillingDate])).toEqual([
      ["mrr", "SUIDF-FR-XXX", "Quarterly", "2026-01-15"],
      ["ps", "PSIDF-FR-XXX", null, null],
    ]);
  });
  it("signale les valeurs illisibles ligne par ligne et refuse un classeur sans colonne de client", () => {
    const parsed = parseFlatRows([
      [
        "Client final",
        "TVA du client facturé (%)",
        "Client facturé",
        "Code long",
        "Périodicité",
        "Première facturation",
      ],
      ["Acme", "abc", "Acme Holding", "SUACM-FR-XXX", "tous les jours", "pas une date"],
    ]);
    expect(parsed.problems.map((p) => p.row)).toEqual([2, 2, 2]);
    expect(parseFlatRows([["Nom du truc"], ["x"]]).problems).toHaveLength(1);
  });
  it("l'export est relisible par l'import", () => {
    const data = rows({ lines: [line({ vatRate: "0" })] });
    const out = referentialToRows(data, buildLineRows(data));
    expect(out[0]).toContain(COLUMN_HEADERS.endCustomer);
    const parsed = parseFlatRows(out);
    expect(parsed.problems).toEqual([]);
    expect(parsed.seed.endCustomers[0]).toMatchObject({
      name: "IDFm",
      shortCode: "IDF",
      billable: "Worldline",
    });
    expect(parsed.seed.billables[0]).toMatchObject({
      name: "Worldline",
      vatRate: "0.2",
      paymentDelayDays: 60,
      pennylaneCustomerId: "111936319",
    });
    expect(parsed.seed.lines[0]).toMatchObject({
      longCode: "SUIDF-FR-XXX",
      vatRate: "0",
      frequency: "Quarterly",
      firstBillingDate: "2026-01-15",
      product: "Licence",
    });
  });

  it("les notes d'un client sans ligne et d'un client facturé seul font l'aller-retour", () => {
    const data = rows({
      lines: [],
      ends: [{ ...rows().ends[0], notes: "À relancer en janvier" }],
      billables: [
        ...rows().billables,
        {
          ...rows().billables[0],
          id: "b-seul",
          name: "Facturé seul",
          pennylaneId: null,
          notes: "Ancien contrat",
        },
      ],
    });
    const parsed = parseFlatRows(referentialToRows(data, buildLineRows(data)));
    expect(parsed.problems).toEqual([]);
    expect(parsed.seed.endCustomers.find((e) => e.name === "IDFm")?.notes).toBe("À relancer en janvier");
    expect(parsed.seed.billables.find((b) => b.name === "Facturé seul")?.notes).toBe("Ancien contrat");
  });
});

describe("TVA du cut-off", () => {
  it("les factures priment ; la base ne comble que les clients sans facture", () => {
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
