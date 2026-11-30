import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { daxErrorDetail, PowerBiResultTooLargeError, parseExecuteQueries } from "./client";

describe("réponses Execute Queries", () => {
  it("donne le détail d'une erreur Power BI, même si `details` n'est pas une liste", () => {
    expect(
      daxErrorDetail({
        "pbi.error": { code: "Q1", details: [{ detail: { value: "Colonne inconnue" } }] },
      }),
    ).toBe("Q1 : Colonne inconnue");
    expect(daxErrorDetail({ "pbi.error": { code: "X", details: {} } })).toBe("X");
  });

  it("signale un résultat en erreur comme à redécouper", () => {
    expect(() => parseExecuteQueries({ results: [{ error: { code: "Truncated" } }] })).toThrow(
      PowerBiResultTooLargeError,
    );
  });

  it("garde le message de la requête en erreur", () => {
    expect(() => parseExecuteQueries({ error: { "pbi.error": { code: "X", details: "texte" } } })).toThrow(
      "Power BI a retourné une erreur de requête. (X)",
    );
  });
});
