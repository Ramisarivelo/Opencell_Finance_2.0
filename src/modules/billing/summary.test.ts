import { describe, expect, it } from "vitest";
import type { MrrSourceRecord, SourceBlock } from "@/lib/contracts/billing-source";
import { summarizeSource } from "./summary";

function rec(scenario: string, period: string, sourceBlock: SourceBlock, amount: string): MrrSourceRecord {
  return {
    scenario,
    endCustomer: "ACME",
    projectCode: "P1",
    projectName: null,
    revenueSubcategory: null,
    revenueCategory: null,
    dealStatus: null,
    billingMode: null,
    mrrVatPercent: null,
    annualRenewalDate: null,
    billingStartDate: null,
    startDate: null,
    period,
    sourceBlock,
    amount,
    sourceSheet: "s",
    sourceRow: 1,
    sourceId: "x",
    sourceCell: null,
    sourceColumn: null,
    lineNumber: 1,
    rowKey: "1",
  };
}

const records = [
  rec("BC", "2026-09-01", "Closing", "50.00"), // avant la clôture : ignoré
  rec("BC", "2026-10-01", "Closing", "100.10"),
  rec("BC", "2026-11-01", "Closing", "110.00"),
  rec("BC", "2026-12-01", "Closing", "120.00"),
  rec("BC", "2026-12-01", "New", "10.00"),
  rec("BC", "2026-11-01", "Churn", "-5.50"),
  rec("BC", "2026-11-01", "Professional Services", "30.00"),
  rec("BC", "2027-01-01", "Closing", "200.00"),
  rec("BC", "2027-02-01", "Closing", "210.00"),
  rec("BC", "2027-02-01", "Upsell", "10.00"),
  rec("BC", "2027-02-01", "Downsell", "-1.00"),
  rec("BC", "2027-02-01", "Professional Services", "5.25"),
  rec("MC", "2026-10-01", "Closing", "90.00"),
];

describe("summarizeSource", () => {
  it("calcule MRR de clôture, fin d'année, revenu Licensing / PS et mouvements par année", () => {
    const [bc] = summarizeSource(records, "2026-10", ["BC"]);
    expect(bc.closingMrr).toBe("100.10");
    expect(bc.years.map((y) => [y.year, y.index])).toEqual([
      [2026, 1],
      [2027, 2],
    ]);
    const [y1, y2] = bc.years;
    expect(y1.yearEndMrr).toBe("120.00");
    // Année civile complète : le mois réel de septembre (avant la clôture) compte.
    expect(y1.licensing).toBe("380.10");
    expect(y1.services).toBe("30.00");
    expect(y1.revenue).toBe("410.10");
    expect(y1.movements).toEqual({ New: "10.00", Upsell: "0.00", Downsell: "0.00", Churn: "-5.50" });
    // L'horizon s'arrête en février 2027 : le dernier mois disponible fait foi.
    expect(y2.lastMonth).toBe("2027-02");
    expect(y2.yearEndMrr).toBe("210.00");
    expect(y2.licensing).toBe("410.00");
    expect(y2.services).toBe("5.25");
    expect(y2.movements).toMatchObject({ Upsell: "10.00", Downsell: "-1.00" });
  });

  it("filtre les scénarios et renvoie tous les scénarios sans filtre", () => {
    expect(summarizeSource(records, "2026-10").map((s) => s.scenario)).toEqual(["BC", "MC"]);
    expect(summarizeSource(records, "2026-10", ["MC"])[0].closingMrr).toBe("90.00");
    expect(summarizeSource(records, "2026-10", ["ZZ"])).toEqual([]);
  });

  it("mois de clôture sans MRR : 0,00", () => {
    expect(summarizeSource(records, "2026-11", ["MC"])[0].closingMrr).toBe("0.00");
  });
});
