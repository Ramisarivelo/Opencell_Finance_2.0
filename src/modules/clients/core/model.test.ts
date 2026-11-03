import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import type { DimensionData } from "./dimension";
import { type BuildInputs, buildReferentialSeed } from "./model";

const TODAY = "2026-11-03";

const fact = (over: Partial<FactRevenueLine>): FactRevenueLine => ({
  invoiceId: "F1",
  invoiceLineId: "1",
  endCustomer: "Acme",
  billableCustomer: "Acme",
  shortCode: null,
  longCode: "SUACM-FR-XXX",
  project: "Projet A",
  revenueCategory: "Licensing",
  revenueSubCategory: "Licence",
  vatRate: "0.2",
  invoiceDate: "2026-10-20",
  accrualDate: null,
  periodStartDate: "2026-10-01",
  periodEndDate: "2026-12-31",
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

const build = (inputs: Partial<BuildInputs>) => buildReferentialSeed({ today: TODAY, ...inputs });
const end = (r: ReturnType<typeof build>, name: string) => r.seed.endCustomers.find((e) => e.name === name);
const bill = (r: ReturnType<typeof build>, name: string) => r.seed.billables.find((b) => b.name === name);
const lines = (r: ReturnType<typeof build>, endName: string) =>
  r.seed.lines.filter((l) => l.endCustomer === endName);

const dimension = (over: Partial<DimensionData> = {}): DimensionData => ({
  endCustomers: [],
  projects: [],
  billables: [],
  pennylane: [],
  ...over,
});

describe("construction depuis Fact_Revenue seul", () => {
  const result = build({
    facts: [
      fact({}),
      fact({
        invoiceId: "F0",
        invoiceDate: "2025-10-20",
        periodStartDate: "2025-10-01",
        periodEndDate: "2025-12-31",
      }),
      fact({
        invoiceId: "F2",
        longCode: "PSACM-FR-XXX",
        revenueCategory: "Professional Services",
        revenueSubCategory: "Intégration",
      }),
      fact({ invoiceId: "F3", longCode: "NAACM-FR-XXX" }),
    ],
  });

  it("crée un client final, un client facturé et une ligne par code et produit", () => {
    expect(result.seed.endCustomers.map((e) => e.name)).toEqual(["Acme"]);
    expect(result.seed.billables.map((b) => b.name)).toEqual(["Acme"]);
    expect(end(result, "Acme")).toMatchObject({ status: "active", billable: "Acme", shortCode: "ACM" });
    const [mrr, ps] = lines(result, "Acme");
    expect(mrr).toMatchObject({
      kind: "mrr",
      longCode: "SUACM-FR-XXX",
      projectCode: "ACM-FR-XXX",
      product: "Licence",
      frequency: "Quarterly",
      firstBillingDate: "2025-10-01",
      firstBillingSource: "invoice",
      billable: null,
      status: "active",
    });
    expect(ps).toMatchObject({
      kind: "ps",
      longCode: "PSACM-FR-XXX",
      frequency: null,
      firstBillingDate: null,
    });
  });

  it("prend la TVA du client facturé (dernière facture) et ne la répète pas sur les lignes", () => {
    expect(bill(result, "Acme")?.vatRate).toBe("0.2");
    expect(lines(result, "Acme").every((l) => l.vatRate === null)).toBe(true);
  });

  it("ignore les codes hors périmètre (ni SU ni PS) et le signale", () => {
    expect(lines(result, "Acme").map((l) => l.longCode)).not.toContain("NAACM-FR-XXX");
    expect(result.anomalies.find((a) => a.code === "OUT_OF_SCOPE")?.examples).toEqual(["NAACM-FR-XXX"]);
  });

  it("une ligne non facturée depuis plus de 13 mois est terminée", () => {
    const old = build({
      facts: [
        fact({ invoiceDate: "2024-05-10", periodStartDate: "2024-05-01", periodEndDate: "2024-07-31" }),
      ],
    });
    expect(lines(old, "Acme")[0].status).toBe("ended");
    expect(end(old, "Acme")?.status).toBe("inactive");
  });

  it("ne reprend ni le délai médian ni le Deal status des factures (historiques)", () => {
    const [mrr] = lines(result, "Acme");
    expect(mrr.dealStatus).toBeNull();
    expect(mrr.paymentDelayDays).toBeNull();
    expect(bill(result, "Acme")?.paymentDelayDays).toBeNull();
  });

  it("une TVA de ligne différente de celle du client facturé devient une surcharge de la ligne", () => {
    const r = build({
      facts: [
        fact({ invoiceDate: "2026-10-20" }),
        fact({
          invoiceId: "F9",
          longCode: "SUACM-FR-EXP",
          revenueSubCategory: "Export",
          vatRate: "0",
          invoiceDate: "2026-09-10",
        }),
      ],
    });
    const export_ = lines(r, "Acme").find((l) => l.product === "Export");
    expect(bill(r, "Acme")?.vatRate).toBe("0.2");
    expect(export_?.vatRate).toBe("0");
  });
});

describe("IDFm et Worldline : deux clients finaux, un seul client facturé", () => {
  const facts = [
    fact({
      endCustomer: "IDFm",
      billableCustomer: "Worldline",
      longCode: "SUIDF-FR-XXX",
      revenueSubCategory: "Licence",
    }),
    // Erreur de saisie : le client facturé est écrit en End customer sur les codes de IDFm.
    fact({
      invoiceId: "F5",
      endCustomer: "WORLDLINE FRANCE SAS",
      billableCustomer: "Worldline",
      longCode: "SUIDF-FR-XXX",
    }),
    fact({
      invoiceId: "F6",
      endCustomer: "WORLDLINE FRANCE SAS",
      billableCustomer: "Worldline",
      longCode: "PSIDF-FR-XXX",
      revenueCategory: "Professional Services",
      revenueSubCategory: "Intégration",
    }),
    fact({
      invoiceId: "F7",
      endCustomer: "Worldline",
      billableCustomer: "Worldline",
      longCode: "SUWOR-FR-BMP",
      revenueSubCategory: "Bill match pay",
    }),
  ];
  const dim = dimension({
    endCustomers: [
      {
        name: "IDFm",
        shortCode: "IDF",
        groupName: "IDFm",
        country: "FR",
        active: true,
        mainBillable: "Worldline",
        otherNames: ["Worldline France Sas"],
      },
      {
        name: "Worldline",
        shortCode: "WOR",
        groupName: "Worldline",
        country: "FR",
        active: true,
        mainBillable: "Worldline",
        otherNames: [],
      },
    ],
    projects: [
      {
        endCustomer: "IDFm",
        baseCode: "IDF-FR-XXX",
        suCode: "SUIDF-FR-XXX",
        psCode: "PSIDF-FR-XXX",
        name: "NA",
        shortCode: "IDF",
        start: null,
        end: null,
        active: true,
        prospect: false,
        mainBillable: "Worldline",
      },
      {
        endCustomer: "Worldline",
        baseCode: "WOR-FR-BMP",
        suCode: "SUWOR-FR-BMP",
        psCode: "PSWOR-FR-BMP",
        name: "Bill, match & pay",
        shortCode: "WOR",
        start: null,
        end: null,
        active: true,
        prospect: false,
        mainBillable: "Worldline",
      },
    ],
    billables: [
      {
        name: "Worldline",
        legalName: "WORLDLINE FRANCE SAS",
        pennylaneId: "111936319",
        city: "Bezons",
        country: "FR",
      },
    ],
    pennylane: [
      { id: "111936319", name: "WORLDLINE FRANCE SAS", paymentDays: 60, city: "Bezons", country: "FR" },
    ],
  });
  const result = build({ facts, dimension: dim });

  it("deux clients finaux distincts, avec chacun son code court", () => {
    expect(result.seed.endCustomers.map((e) => [e.name, e.shortCode])).toEqual([
      ["IDFm", "IDF"],
      ["Worldline", "WOR"],
    ]);
  });

  it("un seul client facturé Worldline, relié à Pennylane (identifiant, dénomination légale, 60 jours)", () => {
    expect(result.seed.billables).toHaveLength(1);
    expect(bill(result, "Worldline")).toMatchObject({
      pennylaneCustomerId: "111936319",
      legalName: "WORLDLINE FRANCE SAS",
      paymentDelayDays: 60,
      vatRate: "0.2",
    });
    expect(end(result, "IDFm")?.billable).toBe("Worldline");
    expect(end(result, "Worldline")?.billable).toBe("Worldline");
  });

  it("les codes désignent le bon client final malgré le nom mal saisi", () => {
    expect(lines(result, "IDFm").map((l) => l.longCode)).toEqual(["SUIDF-FR-XXX", "PSIDF-FR-XXX"]);
    expect(lines(result, "Worldline").map((l) => l.longCode)).toEqual(["SUWOR-FR-BMP"]);
    // Le nom saisi à tort reste reconnu comme une orthographe de IDFm.
    expect(end(result, "IDFm")?.aliases.map((a) => a.alias.toLowerCase())).toContain("worldline france sas");
  });
});

describe("RTTB : le nom Pennylane est la dénomination légale du client facturé, pas un autre client", () => {
  const r = build({
    facts: [fact({ endCustomer: "RTTB", billableCustomer: "RTTB", longCode: "SURTB-FR-XXX" })],
    dimension: dimension({
      billables: [
        {
          name: "RTTB",
          legalName: "REGIE DES TRANSPORTS DU TERRITOIRE DE BELFORT",
          pennylaneId: "147816002",
          city: "Belfort",
          country: "FR",
        },
      ],
      pennylane: [
        {
          id: "147816002",
          name: "REGIE DES TRANSPORTS DU TERRITOIRE DE BELFORT",
          paymentDays: 60,
          city: "Belfort",
          country: "FR",
        },
      ],
    }),
  });
  it("une seule fiche cliente facturée, avec son alias légal", () => {
    expect(r.seed.billables.map((b) => b.name)).toEqual(["RTTB"]);
    expect(bill(r, "RTTB")).toMatchObject({ pennylaneCustomerId: "147816002", paymentDelayDays: 60 });
    expect(bill(r, "RTTB")?.aliases.map((a) => a.alias)).toContain(
      "REGIE DES TRANSPORTS DU TERRITOIRE DE BELFORT",
    );
    expect(r.seed.endCustomers.map((e) => e.name)).toEqual(["RTTB"]);
  });
});

describe("client facturé saisi à la place du client final", () => {
  it("sans classeur : créé d'après son nom et signalé", () => {
    const r = build({
      facts: [
        // Le nom ILIADE est ailleurs un client facturé, et ici le client facturé du code est un autre.
        fact({ endCustomer: "ILIADE", billableCustomer: "Iliade Groupe", longCode: "SUEND-ES-XXX" }),
        fact({ invoiceId: "F8", endCustomer: "Autre", billableCustomer: "ILIADE", longCode: "SUAUT-ES-XXX" }),
      ],
    });
    expect(r.anomalies.find((a) => a.code === "END_NAME_IS_BILLABLE")?.examples[0]).toContain("ILIADE");
  });

  it("un client qui se facture lui-même n'est pas une anomalie ; sans classeur, créer les clients d'après leur nom non plus", () => {
    const r = build({
      facts: [fact({ endCustomer: "Alpiq", billableCustomer: "Alpiq", longCode: "SUALQ-FR-B2C" })],
    });
    expect(r.anomalies.map((a) => a.code)).not.toContain("END_NAME_IS_BILLABLE");
    expect(r.anomalies.map((a) => a.code)).not.toContain("END_FROM_NAME");
  });

  it("le trigramme du classeur retrouve le vrai client final", () => {
    const r = build({
      facts: [
        fact({
          endCustomer: "SOPRA STERIA GROUP",
          billableCustomer: "Sopra Steria Group",
          longCode: "SULPO-FR-XXX",
        }),
      ],
      dimension: dimension({
        endCustomers: [
          {
            name: "La Poste",
            shortCode: "LPO",
            groupName: null,
            country: "FR",
            active: true,
            mainBillable: null,
            otherNames: [],
          },
        ],
      }),
    });
    expect(r.seed.endCustomers.map((e) => e.name)).toEqual(["La Poste"]);
    expect(lines(r, "La Poste")[0].longCode).toBe("SULPO-FR-XXX");
    expect(end(r, "La Poste")?.billable).toBe("Sopra Steria Group");
    expect(end(r, "La Poste")?.aliases.map((a) => a.alias)).toContain("SOPRA STERIA GROUP");
  });

  it("un trigramme partagé ne désigne pas de propriétaire", () => {
    const r = build({
      facts: [fact({ endCustomer: "Inconnu", longCode: "SUNBI-FR-XXX" })],
      dimension: dimension({
        endCustomers: [
          {
            name: "NBI",
            shortCode: "NBI",
            groupName: null,
            country: null,
            active: null,
            mainBillable: null,
            otherNames: [],
          },
          {
            name: "NBN",
            shortCode: "NBI",
            groupName: null,
            country: null,
            active: null,
            mainBillable: null,
            otherNames: [],
          },
        ],
      }),
    });
    expect(lines(r, "Inconnu")).toHaveLength(1);
  });
});

describe("projets du classeur", () => {
  const dim = dimension({
    endCustomers: [
      {
        name: "Nouveau",
        shortCode: "NEW",
        groupName: null,
        country: "FR",
        active: null,
        mainBillable: null,
        otherNames: [],
      },
      {
        name: "Ancien",
        shortCode: "OLD",
        groupName: null,
        country: "FR",
        active: false,
        mainBillable: null,
        otherNames: [],
      },
    ],
    projects: [
      {
        endCustomer: "Nouveau",
        baseCode: "NEW-FR-API",
        suCode: "SUNEW-FR-API",
        psCode: "PSNEW-FR-API",
        name: "API",
        shortCode: "NEW",
        start: null,
        end: null,
        active: null,
        prospect: true,
        mainBillable: "Nouveau Holding",
      },
      {
        endCustomer: "Ancien",
        baseCode: "OLD-FR-XXX",
        suCode: "SUOLD-FR-XXX",
        psCode: null,
        name: "XXX",
        shortCode: "OLD",
        start: "2018-01-01",
        end: "2020-01-01",
        active: null,
        prospect: false,
        mainBillable: null,
      },
    ],
  });
  const r = build({ dimension: dim });

  it("un projet dont le trigramme commence par PS (Stellantis : PSA) reçoit ses codes de facture SU et PS", () => {
    const psa = build({
      dimension: dimension({
        endCustomers: [
          {
            name: "Stellantis",
            shortCode: "PSA",
            groupName: null,
            country: "FR",
            active: true,
            mainBillable: null,
            otherNames: [],
          },
        ],
        projects: [
          {
            endCustomer: "Stellantis",
            baseCode: "PSA-FR-001",
            suCode: null,
            psCode: null,
            name: "Plateforme",
            shortCode: "PSA",
            start: null,
            end: null,
            active: true,
            prospect: false,
            mainBillable: null,
          },
        ],
      }),
      // Une facture sur le code PS : le client est retrouvé par le code (trigramme PSA), pas par le nom.
      facts: [
        fact({ endCustomer: "STELLANTIS AUTO", longCode: "PSPSA-FR-001", revenueCategory: "Services" }),
      ],
    });
    expect(psa.seed.endCustomers.map((e) => e.name)).toEqual(["Stellantis"]);
    expect(lines(psa, "Stellantis").map((l) => [l.kind, l.longCode])).toEqual(
      expect.arrayContaining([
        ["mrr", "SUPSA-FR-001"],
        ["ps", "PSPSA-FR-001"],
      ]),
    );
    expect(lines(psa, "Stellantis").every((l) => l.projectCode === "PSA-FR-001")).toBe(true);
  });

  it("un projet sans facture devient une ligne MRR à venir ; un prospect reste prospect", () => {
    expect(lines(r, "Nouveau")).toHaveLength(1);
    expect(lines(r, "Nouveau")[0]).toMatchObject({
      kind: "mrr",
      longCode: "SUNEW-FR-API",
      projectCode: "NEW-FR-API",
      projectName: "API",
      frequency: null,
      firstBillingDate: null,
      status: "active",
    });
    expect(end(r, "Nouveau")).toMatchObject({ status: "prospect", billable: "Nouveau Holding" });
    expect(lines(r, "Nouveau")[0].billable).toBeNull();
  });

  it("un projet terminé sans facture n'est pas recréé ; son client reste inactif", () => {
    expect(lines(r, "Ancien")).toEqual([]);
    expect(end(r, "Ancien")?.status).toBe("inactive");
  });

  it("les factures priment sur la date de fin du classeur", () => {
    const withInvoices = build({
      dimension: dim,
      facts: [fact({ endCustomer: "Ancien", longCode: "SUOLD-FR-XXX", billableCustomer: "Ancien" })],
    });
    expect(lines(withInvoices, "Ancien")[0].status).toBe("active");
    expect(end(withInvoices, "Ancien")?.status).toBe("active");
  });
});

describe("Neon : versions MRR, compléments, première version de la base", () => {
  const facts = [fact({ endCustomer: "Acme", longCode: "SUACM-FR-XXX" })];

  it("un client à venir des versions MRR devient un client final prospect avec ses lignes", () => {
    const r = build({
      facts,
      mrr: [
        {
          client: "Futur",
          projectCode: "SUFUT-FR-XXX",
          projectName: "P",
          product: "Licence",
          frequency: "Annual",
          vatPercent: "20",
          startDate: "2027-01-15",
          kind: "mrr",
          origin: "manual",
        },
      ],
    });
    expect(end(r, "Futur")?.status).toBe("prospect");
    expect(lines(r, "Futur")[0]).toMatchObject({
      frequency: "Annual",
      firstBillingDate: "2027-01-15",
      firstBillingSource: "manual",
      vatRate: "0.2",
    });
  });

  it("une ligne MRR au nom mal saisi retrouve son client par le code et devient un alias", () => {
    const r = build({
      facts,
      mrr: [
        {
          client: "ACME SAS",
          projectCode: "SUACM-FR-XXX",
          projectName: null,
          product: "Licence",
          frequency: null,
          vatPercent: null,
          startDate: null,
          kind: "mrr",
          origin: "fact_revenue",
        },
      ],
    });
    expect(r.seed.endCustomers.map((e) => e.name)).toEqual(["Acme"]);
    expect(end(r, "Acme")?.aliases.map((a) => a.alias)).toContain("ACME SAS");
  });

  it("une ligne MRR ou un complément au code de base (sans SU) rejoint la ligne de facture, sans doublon", () => {
    const r = build({
      facts,
      mrr: [
        {
          client: "Acme",
          projectCode: "ACM-FR-XXX",
          projectName: null,
          product: "Licence",
          frequency: "Annual",
          vatPercent: null,
          startDate: null,
          kind: "mrr",
          origin: "manual",
        },
      ],
      completions: [
        {
          customer: "Acme",
          projectCode: "ACM-FR-XXX",
          values: { billingMode: "Annual", revenueSubCategory: "Licence" },
        },
      ],
    });
    expect(lines(r, "Acme").map((l) => l.longCode)).toEqual(["SUACM-FR-XXX"]);
    expect(lines(r, "Acme")[0].frequency).toBe("Annual");
  });

  it("une saisie manuelle l'emporte sur la périodicité et la date déduites des factures", () => {
    const r = build({
      facts,
      completions: [
        {
          customer: "Acme",
          projectCode: "SUACM-FR-XXX",
          values: {
            billingMode: "Annual",
            anchorDate: "2026-02-01",
            revenueSubCategory: "Licence",
            dealStatus: "Signed",
          },
        },
      ],
    });
    expect(lines(r, "Acme")[0]).toMatchObject({
      frequency: "Annual",
      firstBillingDate: "2026-02-01",
      firstBillingSource: "manual",
      dealStatus: "Signed",
    });
  });

  it("un complément de niveau client fixe le client facturé, la TVA et le délai", () => {
    const r = build({
      completions: [
        {
          customer: "Nouveau client",
          projectCode: null,
          values: { billableCustomer: "Nouveau Holding", vatRate: "0", paymentDelayDays: 45 },
        },
      ],
    });
    expect(end(r, "Nouveau client")).toMatchObject({ status: "prospect", billable: "Nouveau Holding" });
    expect(bill(r, "Nouveau Holding")).toMatchObject({ vatRate: "0", paymentDelayDays: 45 });
  });

  it("de la première version : seules les valeurs modifiées à la main sont reprises", () => {
    const legacyLine = {
      customerName: "Acme",
      kind: "mrr" as const,
      projectCode: "SUACM-FR-XXX",
      projectName: null,
      product: "Licence",
      frequency: "Monthly",
      vatRate: null,
      firstBillingDate: "2030-01-01",
      paymentDelayDays: null,
      revenueCategory: null,
      dealStatus: null,
      status: "active",
    };
    const seeded = build({ facts, legacy: { customers: [], lines: [{ ...legacyLine, edited: false }] } });
    expect(lines(seeded, "Acme")[0]).toMatchObject({
      frequency: "Quarterly",
      firstBillingDate: "2026-10-01",
    });
    const edited = build({ facts, legacy: { customers: [], lines: [{ ...legacyLine, edited: true }] } });
    expect(lines(edited, "Acme")[0]).toMatchObject({
      frequency: "Monthly",
      firstBillingDate: "2030-01-01",
      firstBillingSource: "manual",
    });
  });

  it("une TVA et un délai modifiés à la main sur un client reviennent sur son client facturé", () => {
    const r = build({
      facts,
      legacy: {
        customers: [
          {
            name: "Acme",
            edited: true,
            status: "active",
            billableName: null,
            country: null,
            shortCode: null,
            groupName: null,
            vatRate: "0",
            vatRegime: "export",
            paymentDelayDays: 30,
            pennylaneCustomerId: null,
            notes: null,
            aliases: [],
            lineCount: 1,
          },
        ],
        lines: [],
      },
    });
    expect(bill(r, "Acme")).toMatchObject({ vatRate: "0", vatRegime: "export", paymentDelayDays: 30 });
  });
});

describe("construction déterministe et idempotente", () => {
  it("deux constructions identiques donnent le même résultat", () => {
    const inputs: Partial<BuildInputs> = {
      facts: [
        fact({}),
        fact({
          invoiceId: "F2",
          endCustomer: "Beta",
          billableCustomer: "Beta Holding",
          longCode: "SUBET-FR-XXX",
        }),
      ],
    };
    expect(build(inputs)).toEqual(build(inputs));
  });
});
