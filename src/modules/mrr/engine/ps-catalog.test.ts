import { describe, expect, it } from "vitest";
import { mergePsCatalog } from "./ps-catalog";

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
