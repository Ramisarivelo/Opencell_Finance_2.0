import { describe, expect, it } from "vitest";
import { defaultSubCategories, mergePsCatalog, subCategoryOptions, suggestPsCodes } from "./ps-catalog";

describe("catalogues de la saisie des Professional Services", () => {
  it("réunit Power BI et la version, sans doublon (casse et accents ignorés)", () => {
    const merged = mergePsCatalog(
      {
        clients: ["Acme"],
        projects: [{ client: "Acme", projectCode: "P-1", projectName: "Plateforme", vatPercent: "20" }],
        products: ["Advanced Support"],
      },
      {
        lines: [{ client: "ACME", projectCode: "p-1", projectName: null, product: "Licence" }],
        ps: [{ client: "Globex", projectCode: "P-2", projectName: "Étude", product: "advanced support" }],
      },
    );
    expect(merged.clients).toEqual(["Acme", "Globex"]);
    expect(merged.projects.map((p) => [p.client, p.projectCode, p.projectName])).toEqual([
      ["Acme", "P-1", "Plateforme"],
      ["Globex", "P-2", "Étude"],
    ]);
    // Le produit d'une ligne de licence n'est pas une sous-catégorie de Professional Services.
    expect(merged.products).toEqual(["Advanced Support"]);
  });
});

describe("codes PS proposés", () => {
  const project = (client: string, projectCode: string, projectName: string | null = null) => ({
    client,
    projectCode,
    projectName,
    vatPercent: null,
  });

  it("propose le pendant PS d'un projet SU et le prochain numéro du trigramme", () => {
    const projects = [
      project("IDFM", "SUIDF-FR-001", "Billetique"),
      project("IDFM", "PSIDF-FR-001", "Billetique"),
      project("IDFM", "SUIDF-FR-007", "Plateforme"),
      project("Autre", "SUIDF-FR-012"),
    ];
    expect(suggestPsCodes("idfm", projects)).toEqual([
      { code: "PSIDF-FR-007", projectName: "Plateforme", kind: "counterpart" },
      { code: "PSIDF-FR-013", projectName: null, kind: "next" },
    ]);
  });

  it("ignore les codes de base (trigramme PSA) et les clients inconnus", () => {
    expect(suggestPsCodes("Stellantis", [project("Stellantis", "PSA-FR-001")])).toEqual([]);
    expect(suggestPsCodes("", [project("A", "SUABC-FR-001")])).toEqual([]);
  });
});

describe("sous-catégories par défaut", () => {
  it("met les licences d'abord pour le SU, les services d'abord pour le PS", () => {
    expect(defaultSubCategories("SU")[0]).toBe("License Enterprise");
    expect(defaultSubCategories("PS")[0]).toBe("Expertise Services");
    expect(defaultSubCategories("SU")).toHaveLength(17);
  });

  it("garde les valeurs utilisées en tête, sans doublon avec la liste par défaut", () => {
    const options = subCategoryOptions(["advanced support", "Box"], "SU");
    expect(options.slice(0, 2)).toEqual([
      { value: "advanced support", isDefault: false },
      { value: "Box", isDefault: false },
    ]);
    expect(options.filter((o) => o.value.toLowerCase() === "advanced support")).toHaveLength(1);
    expect(options).toHaveLength(18);
  });

  it("propose le pendant SU d'un projet PS", () => {
    const projects = [{ client: "IDFM", projectCode: "PSIDF-FR-004", projectName: "Étude" }];
    expect(suggestPsCodes("IDFM", projects, "SU")).toEqual([
      { code: "SUIDF-FR-004", projectName: "Étude", kind: "counterpart" },
      { code: "SUIDF-FR-005", projectName: null, kind: "next" },
    ]);
  });
});
