import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  countryCode,
  DIMENSION_SHEET_NAMES,
  isDimensionWorkbook,
  parseCustomerDimension,
  paymentDays,
  type Sheets,
  splitNames,
} from "./dimension";

const sheets: Sheets = {
  Dim_Customer: [
    [
      "Short code",
      "End customer",
      "Group",
      "Country",
      "Active",
      "Main billable customer",
      "Other names (billing / sources)",
    ],
    ["IDF", "IDFm", "IDFm", "France", "Y", "Worldline", "Worldline France Sas"],
    ["WOR", "Worldline", "Worldline", "France / Spain", "N", "Worldline", null],
  ],
  Dim_Customer_Full: [
    [
      "Long code",
      "SU code (invoice)",
      "PS code (invoice)",
      "Is prospect",
      "Customer short code",
      "End customer",
      "Group",
      "Customer country",
      "Customer active",
      "Project",
      "Start date",
      "End date",
      "Project active",
      "Main billable customer",
    ],
    [
      "IDF-FR-XXX",
      "SUIDF-FR-XXX",
      "PSIDF-FR-XXX",
      "N",
      "IDF",
      "IDFm",
      "IDFm",
      "France",
      "Y",
      "NA",
      43830,
      47149,
      "Y",
      "Worldline",
    ],
    [
      "WOR-FR-BMP",
      "SUWOR-FR-BMP",
      "PSWOR-FR-BMP",
      "N",
      "WOR",
      "Worldline",
      "Worldline",
      "France",
      "Y",
      "Bill, match & pay",
      null,
      null,
      null,
      "Worldline",
    ],
    [
      "NEW-FR-API",
      null,
      null,
      "Y",
      "NEW",
      "Nouveau",
      "Nouveau",
      null,
      null,
      "API",
      null,
      null,
      null,
      "Nouveau Holding",
    ],
    [
      "IDF-FR-XXX",
      "SUIDF-FR-XXX",
      "PSIDF-FR-XXX",
      "N",
      "IDF",
      "IDFm",
      "IDFm",
      "France",
      "Y",
      "Doublon",
      null,
      null,
      null,
      null,
    ],
  ],
  Prospects: [
    [
      "Long code",
      "Code prefix",
      "End customer",
      "Group",
      "Project",
      "Country",
      "SU code (invoice)",
      "PS code (invoice)",
      "Main billable customer",
    ],
    ["NBI-FR-API", "NBI", "NBI", "NBI", "Ouest France API", "France", "SUNBI-FR-API", "PSNBI-FR-API", "NBI"],
  ],
  Dim_Billable: [
    ["Billable customer", "Pennylane ID", "Pennylane legal entity", "City", "Country"],
    ["Worldline", 111936319, "WORLDLINE FRANCE SAS", "Bezons", "FR"],
    ["RTTB", null, null, null, null],
  ],
  billable_customer: [
    ["id", "name", "payment_conditions", "billing_address.city", "billing_address.country_alpha2", "name2"],
    [111936319, "WORLDLINE FRANCE SAS", "60_days", "Bezons", "FR", "WORLDLINE FRANCE SAS"],
    [5, "OPENCELL TUNISIA", "custom", "Tunis", "TN", "OPENCELL TUNISIA"],
    [null, "SANS ID", "30_days", null, null, "SANS ID"],
  ],
};

describe("classeur référentiel clients / projets", () => {
  it("reconnaît le format par le nom des feuilles", () => {
    expect(isDimensionWorkbook(["Dim_Customer", "Autre"])).toBe(true);
    expect(isDimensionWorkbook(["Dim_Billable"])).toBe(true);
    expect(isDimensionWorkbook(["Clients"])).toBe(false);
    expect(DIMENSION_SHEET_NAMES).not.toContain("Revenue_database");
  });

  it("convertit pays, conditions de paiement et listes de noms", () => {
    expect(countryCode("France")).toBe("FR");
    expect(countryCode("united kingdom")).toBe("GB");
    expect(countryCode("FR")).toBe("FR");
    expect(countryCode("France / Spain")).toBeNull();
    expect(countryCode("Atlantide")).toBe("Atlantide");
    expect(paymentDays("60_days")).toBe(60);
    expect(paymentDays("custom")).toBeNull();
    expect(splitNames("Iliade (2056) ; Cognizant (3328);Iliade")).toEqual(["Iliade", "Cognizant"]);
  });

  it("lit clients finaux (avec leurs autres noms), projets, clients facturés et clients Pennylane", () => {
    const { data, problems, recognized } = parseCustomerDimension(sheets);
    expect(recognized).toEqual([
      "Dim_Customer",
      "Dim_Customer_Full",
      "Prospects",
      "Dim_Billable",
      "billable_customer",
    ]);
    const byName = Object.fromEntries(data.endCustomers.map((e) => [e.name, e]));
    expect(byName.IDFm).toMatchObject({
      shortCode: "IDF",
      groupName: "IDFm",
      country: "FR",
      active: true,
      mainBillable: "Worldline",
      otherNames: ["Worldline France Sas"],
    });
    // Plusieurs pays : inconnu, repris du projet (la première feuille ne fait pas foi pour un pays ambigu).
    expect(byName.Worldline).toMatchObject({ shortCode: "WOR", active: false, country: "FR" });
    expect(byName.Nouveau).toMatchObject({ shortCode: "NEW", mainBillable: "Nouveau Holding" });
    expect(byName.NBI).toMatchObject({ shortCode: "NBI" });
    // Projets : un par code de base ; les doublons sont ignorés ; les prospects sont signalés.
    expect(data.projects.map((p) => [p.baseCode, p.suCode, p.psCode, p.prospect])).toEqual([
      ["IDF-FR-XXX", "SUIDF-FR-XXX", "PSIDF-FR-XXX", false],
      ["WOR-FR-BMP", "SUWOR-FR-BMP", "PSWOR-FR-BMP", false],
      ["NEW-FR-API", null, null, true],
      ["NBI-FR-API", "SUNBI-FR-API", "PSNBI-FR-API", true],
    ]);
    expect(data.projects[0]).toMatchObject({
      name: "NA",
      start: "2019-12-31",
      end: "2029-01-31",
      active: true,
    });
    // Clients facturés : Pennylane rapproché par la dimension ; clients Pennylane avec leurs conditions de paiement.
    expect(data.billables[0]).toEqual({
      name: "Worldline",
      legalName: "WORLDLINE FRANCE SAS",
      pennylaneId: "111936319",
      city: "Bezons",
      country: "FR",
    });
    expect(data.pennylane.map((p) => [p.id, p.paymentDays, p.country])).toEqual([
      ["111936319", 60, "FR"],
      ["5", null, "TN"],
    ]);
    expect(problems.map((p) => p.message)).toEqual([expect.stringContaining("SANS ID")]);
  });
});

const FILE = "data/clients/Customer_full.xlsx";
describe.skipIf(!existsSync(FILE))("classeur réel Customer_full.xlsx (local, non versionné)", () => {
  it("se lit sans erreur et produit des clients, projets et clients facturés cohérents", async () => {
    const { readFile } = await import("node:fs/promises");
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await readFile(FILE)) as unknown as ArrayBuffer);
    const all: Sheets = {};
    for (const ws of workbook.worksheets) {
      if (!DIMENSION_SHEET_NAMES.includes(ws.name)) continue;
      const rowsOf: (string | number | Date | null)[][] = [];
      for (let r = 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const cells: (string | number | Date | null)[] = [];
        for (let c = 1; c <= ws.columnCount; c++) {
          const v = row.getCell(c).value as unknown;
          const value =
            v && typeof v === "object" && "result" in (v as object) ? (v as { result: unknown }).result : v;
          cells.push(
            (value && typeof value === "object" && !(value instanceof Date)
              ? null
              : (value ?? null)) as never,
          );
        }
        rowsOf.push(cells);
      }
      all[ws.name] = rowsOf;
    }
    const { data, problems } = parseCustomerDimension(all);
    expect(data.endCustomers.length).toBeGreaterThan(60);
    expect(data.projects.length).toBeGreaterThan(100);
    expect(data.billables.length).toBeGreaterThan(60);
    expect(data.pennylane.length).toBeGreaterThan(30);
    const idf = data.endCustomers.find((e) => e.name.toLowerCase() === "idfm");
    expect(idf).toMatchObject({ shortCode: "IDF", mainBillable: "Worldline" });
    console.log(
      `Customer_full : ${data.endCustomers.length} clients finaux, ${data.projects.length} projets, ` +
        `${data.billables.length} clients facturés, ${data.pennylane.length} clients Pennylane, ${problems.length} points à vérifier`,
    );
  }, 120_000);
});
