import { describe, expect, it } from "vitest";
import { isNegativeAllowedCustomer } from "./negative-customer";
import { hasRole, isRole, normalizeEmail } from "./roles";

describe("rôles", () => {
  it("lecteur < éditeur < administrateur", () => {
    expect(hasRole("viewer", "viewer")).toBe(true);
    expect(hasRole("viewer", "editor")).toBe(false);
    expect(hasRole("editor", "editor")).toBe(true);
    expect(hasRole("editor", "admin")).toBe(false);
    expect(hasRole("admin", "viewer")).toBe(true);
    expect(hasRole("admin", "editor")).toBe(true);
  });

  it("aucun rôle = aucun droit", () => {
    expect(hasRole(null, "viewer")).toBe(false);
    expect(hasRole(undefined, "viewer")).toBe(false);
  });

  it("reconnaît les rôles valides et normalise les adresses", () => {
    expect(isRole("editor")).toBe(true);
    expect(isRole("root")).toBe(false);
    expect(normalizeEmail("  Marcel.Razafi@Bios-Expertise.com ")).toBe("marcel.razafi@bios-expertise.com");
  });
});

describe("clients NBN / NBI", () => {
  it("reconnaît NBN et NBI par mot entier", () => {
    expect(isNegativeAllowedCustomer("NBN Co")).toBe(true);
    expect(isNegativeAllowedCustomer("nbi")).toBe(true);
    expect(isNegativeAllowedCustomer("NBN-Co")).toBe(true);
    expect(isNegativeAllowedCustomer("Banbnx")).toBe(false);
    expect(isNegativeAllowedCustomer(null)).toBe(false);
  });
});
