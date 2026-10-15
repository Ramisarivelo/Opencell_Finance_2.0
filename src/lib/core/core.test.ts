import { describe, expect, it } from "vitest";
import { addMonths, diffDays, endOfMonth, lastDay, monthRange, toIsoDate } from "./dates";
import { frMoney, frNumber, frPercent } from "./format";
import { roundMoney, sum, toDecimal } from "./money";
import { norm } from "./text";

describe("money", () => {
  it("arrondit au demi loin de zéro comme ROUND_HALF_UP de Python", () => {
    expect(roundMoney("2.345").toFixed(2)).toBe("2.35");
    expect(roundMoney("-2.345").toFixed(2)).toBe("-2.35");
    expect(roundMoney("2.344").toFixed(2)).toBe("2.34");
  });
  it("lit les saisies françaises", () => {
    expect(toDecimal("1 234,50")?.toString()).toBe("1234.5");
    expect(toDecimal("20%")?.toString()).toBe("0.2");
    expect(toDecimal("")).toBeNull();
    expect(() => toDecimal("abc")).toThrow();
  });
  it("additionne sans erreur binaire", () => {
    expect(sum([0.1, 0.2]).toString()).toBe("0.3");
  });
});

describe("dates", () => {
  it("calcule les fins de mois et écarts", () => {
    expect(lastDay("2024-02")).toBe("2024-02-29");
    expect(endOfMonth("2026-01-15", 1)).toBe("2026-02-28");
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(diffDays("2026-01-01", "2026-03-01")).toBe(59);
    expect(monthRange("2026-11", "2027-01")).toEqual(["2026-11", "2026-12", "2027-01"]);
  });
  it("convertit les valeurs importées", () => {
    expect(toIsoDate("07/10/2026")).toBe("2026-10-07");
    expect(toIsoDate("2026-10-07T00:00:00")).toBe("2026-10-07");
    expect(toIsoDate(new Date(Date.UTC(2026, 9, 7)))).toBe("2026-10-07");
    expect(toIsoDate(46302)).toBe("2026-10-07");
  });
});

describe("format", () => {
  it("formate à la française", () => {
    expect(frNumber("1234567.891")).toBe("1 234 567,89");
    expect(frMoney("-12.5")).toBe("−12,50 €");
    expect(frPercent("0.286")).toBe("28,6 %");
    expect(frNumber(null)).toBe("—");
  });
});

describe("norm", () => {
  it("normalise les clés de rapprochement", () => {
    expect(norm("  Société Générale’s – SA ")).toBe("societe generale s sa");
  });
});
