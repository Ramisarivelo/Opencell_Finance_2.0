import { describe, expect, it } from "vitest";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { horizonForForecast } from "./forecast-facts";

const line = (
  periodMonth: string,
  mrr: string | null,
  source = "Forecast",
  extra: Partial<FactForecastLine> = {},
): FactForecastLine =>
  ({
    periodMonth,
    mrr,
    source,
    longCode: "SUACM-FR-001",
    revenueCategory: "Licensing",
    ...extra,
  }) as unknown as FactForecastLine;

const base = { start: "2025-12", end: "2027-12" };
const options = { closingMonth: "2026-10", maxSpanYears: 10 };

describe("horizon d'un MRR créé depuis Power BI", () => {
  it("prolonge l'horizon jusqu'à la dernière année de prévision", () => {
    const lines = [line("2027-06", "10"), line("2028-03", "12"), line("2028-11", "12")];
    expect(horizonForForecast(base, lines, options)).toEqual({ start: "2025-12", end: "2028-12" });
  });

  it("garde l'horizon par défaut sans prévision au-delà", () => {
    expect(horizonForForecast(base, [line("2027-06", "10")], options)).toBe(base);
  });

  it("ignore les lignes vides, hors sources retenues ou au-delà de la limite", () => {
    const lines = [line("2028-03", "0"), line("2029-01", "5", "Other"), line("2040-01", "5")];
    expect(horizonForForecast(base, lines, { ...options, sources: ["Forecast"] })).toBe(base);
  });

  it("compte une année de PS seuls (MRR nul, Revenue MTD non nul)", () => {
    const ps = line("2028-05", "0.00", "Forecast", {
      longCode: "PSACM-FR-001",
      revenueCategory: "Professional Services",
      revenueMtd: "5000",
    });
    expect(horizonForForecast(base, [ps], options).end).toBe("2028-12");
  });

  it("ignore une ligne que l'import écarterait (sans code projet)", () => {
    const noCode = line("2029-01", "10", "Forecast", { longCode: null, shortCode: null });
    expect(horizonForForecast(base, [noCode], options)).toBe(base);
  });
});
