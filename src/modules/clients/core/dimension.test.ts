import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  countryCode,
  isDimensionWorkbook,
  parseCustomerDimension,
  paymentDays,
  type Sheets,
} from "./dimension";

const sheets: Sheets = {
  Dim_Customer: [
    ["Short code", "End customer", "Group", "Country", "Active", "Main billable customer"],
    ["ALQ", "Alpiq", "Alpiq", "France", "Y", "Alpiq Retail France"],
    ["ACT", "Actility", "Actility", "France / Spain", "N", "Actility"],
  ],
  Dim_Customer_Full: [
    [
      "Long code",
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
      "ALQ-FR-B2C",
      "N",
      "ALQ",
      "Alpiq",
      "Alpiq",
      "France",
      "Y",
      "Retail B2C",
      43830,
      47149,
      "Y",
      "Alpiq Retail France",
    ],
    [
      "ACT-FR-COM",
      "N",
      "ACT",
      "Actility",
      "Actility",
      "France",
      "N",
      "Comcast",
      42978,
      43039,
      null,
      "Actility",
    ],
    ["NEW-FR-API", "Y", "NEW", "Nouveau", "Nouveau", "France", null, "API", null, null, null, "Nouveau"],
    ["ALQ-FR-B2C", "N", "ALQ", "Alpiq", "Alpiq", "France", "Y", "Doublon", null, null, null, null],
  ],
  Prospects: [
    ["Long code", "End customer", "Group", "Project", "Country", "Main billable customer"],
    ["NBI-FR-API", "NBI", "NBI", "Ouest France API", "France", "NBI"],
    ["NEW-FR-API", "Nouveau", "Nouveau", "déjà vu", "France", "Nouveau"],
  ],
  billable_customer: [
    ["id", "name", "payment_conditions", "billing_address.city", "billing_address.country_alpha2", "name2"],
    [1277931909120, "ALPIQ RETAIL FRANCE", "60_days", "Paris", "FR", "ALPIQ RETAIL FRANCE"],
    [112484733, "ACTILITY", "30_days", "Paris", "FR", "ACTILITY"],
    [5, "OPENCELL TUNISIA", "custom", "Tunis", "TN", "OPENCELL TUNISIA"],
    [null, "SANS ID", "30_days", null, null, "SANS ID"],
  ],
};

describe("classeur référentiel clients / projets", () => {
  it("reconnaît le format par le nom des feuilles", () => {
    expect(isDimensionWorkbook(["Dim_Customer", "Autre"])).toBe(true);
    expect(isDimensionWorkbook(["Clients"])).toBe(false);
  });
  it("convertit pays et conditions de paiement", () => {
    expect(countryCode("France")).toBe("FR");
    expect(countryCode("united kingdom")).toBe("GB");
    expect(countryCode("FR")).toBe("FR");
    expect(countryCode("France / Spain")).toBeNull();
    expect(countryCode("Atlantide")).toBe("Atlantide");
    expect(paymentDays("60_days")).toBe(60);
    expect(paymentDays("custom")).toBeNull();
  });
  it("construit clients, lignes, clients facturés et identifiants Pennylane", () => {
    const parsed = parseCustomerDimension(sheets, "2026-11-03");
    expect(parsed.format).toBe("dimension");
    const byName = Object.fromEntries(parsed.batch.customers.map((c) => [c.name, c]));
    expect(byName.Alpiq).toMatchObject({
      shortCode: "ALQ",
      groupName: "Alpiq",
      country: "FR",
      status: "active",
      billableName: "Alpiq Retail France",
    });
    expect(byName.Alpiq.lines).toHaveLength(1);
    expect(byName.Alpiq.lines[0]).toMatchObject({
      projectCode: "ALQ-FR-B2C",
      projectName: "Retail B2C",
      status: "active",
    });
    // Projet terminé et client inactif.
    expect(byName.Actility).toMatchObject({ status: "inactive", country: "FR" });
    expect(byName.Actility.lines[0].status).toBe("ended");
    // Client dont tous les projets sont des prospects.
    expect(byName.Nouveau.status).toBe("prospect");
    expect(byName.Nouveau.lines).toHaveLength(1);
    expect(byName.NBI.status).toBe("prospect");
    // Pennylane : identifiant (sans notation scientifique), délai, pays ; création si inconnu.
    expect(byName.ACTILITY).toBeUndefined();
    expect(byName.Actility).toMatchObject({ pennylaneCustomerId: "112484733", paymentDelayDays: 30 });
    expect(byName["ALPIQ RETAIL FRANCE"]).toMatchObject({
      pennylaneCustomerId: "1277931909120",
      paymentDelayDays: 60,
    });
    expect(byName["OPENCELL TUNISIA"]).toMatchObject({ country: "TN", paymentDelayDays: null });
    expect(parsed.problems.map((p) => p.message)).toEqual([expect.stringContaining("SANS ID")]);
  });
});

const FILE = "data/clients/Customer_full.xlsx";
describe.skipIf(!existsSync(FILE))("classeur réel Customer_full.xlsx (local, non versionné)", () => {
  it("se lit sans erreur et produit des clients cohérents", async () => {
    const { readFile } = await import("node:fs/promises");
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await readFile(FILE)) as unknown as ArrayBuffer);
    const all: Sheets = {};
    for (const ws of workbook.worksheets) {
      if (!["Dim_Customer", "Dim_Customer_Full", "Prospects", "billable_customer"].includes(ws.name))
        continue;
      const rows: (string | number | Date | null)[][] = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        rows.push(
          (row.values as unknown[]).slice(1).map((v) => {
            const value =
              v && typeof v === "object" && "result" in (v as object) ? (v as { result: unknown }).result : v;
            return (value ?? null) as string | number | Date | null;
          }),
        );
      });
      all[ws.name] = rows;
    }
    const parsed = parseCustomerDimension(all, "2026-11-03");
    expect(parsed.batch.customers.length).toBeGreaterThan(60);
    expect(parsed.batch.customers.reduce((n, c) => n + c.lines.length, 0)).toBeGreaterThan(100);
    console.log(
      `Customer_full : ${parsed.batch.customers.length} clients, ` +
        `${parsed.batch.customers.reduce((n, c) => n + c.lines.length, 0)} lignes, ` +
        `${parsed.batch.customers.filter((c) => c.pennylaneCustomerId).length} avec ID Pennylane, ` +
        `${parsed.problems.length} points à vérifier`,
    );
  }, 120_000);
});
