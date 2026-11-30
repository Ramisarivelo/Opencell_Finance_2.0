import { describe, expect, it } from "vitest";
import { versionYearEnd } from "./repository";

describe("mois « fin d'exercice » de la liste des versions", () => {
  it("décembre de l'année de clôture", () => {
    expect(versionYearEnd("2026-10", "2027-12")).toBe("2026-12");
  });

  it("décembre suivant pour une clôture de décembre", () => {
    expect(versionYearEnd("2026-12", "2027-12")).toBe("2027-12");
  });

  it("borné à la fin de l'horizon", () => {
    expect(versionYearEnd("2026-12", "2027-06")).toBe("2027-06");
  });
});
