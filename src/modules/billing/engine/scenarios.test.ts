import { describe, expect, it } from "vitest";
import { orderedScenarios, scenarioFor } from "./scenarios";

describe("Sales funnel : code SF", () => {
  it("les libellés Sales funnel donnent SF (jamais MC), Mid case reste MC", () => {
    for (const label of ["Sales - Funnel", "Sales Funnel", "Sales case", "SF"]) {
      expect(scenarioFor(label)).toBe("SF");
    }
    expect(scenarioFor("Mid case")).toBe("MC");
    expect(orderedScenarios(["WC", "SF", "BC", "MC"])).toEqual(["BC", "SF", "MC", "WC"]);
  });
});
