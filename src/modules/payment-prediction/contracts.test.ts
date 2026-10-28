import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  coxMedianFromCurve,
  coxSurvivalAt,
  PREDICTION_INTERVAL,
  PREDICTION_RULES,
  PREDICTION_RULES_VERSION,
  predictionFallbackLevel,
  predictionIntervalIsValid,
  predictionIsEvolving,
  predictionNormalizeSegment,
  predictionRoute,
  predictionSegmentKey,
} from "./config";
import {
  PredictionRequestSchema,
  PredictionResponseSchema,
  RequestShape,
  ResponseShape,
  validateExchange,
} from "./contracts";

const directory = new URL("../../../contracts/payment-prediction/", import.meta.url);
const corpus = JSON.parse(readFileSync(new URL("cases.json", directory), "utf8")) as {
  syntheticTestData: boolean;
  cases: { name: string; kind: string; valid: boolean; payload: unknown }[];
};
describe("INT01 shared contract corpus (synthetic fixtures only)", () => {
  it("identifies fixtures as synthetic", () => expect(corpus.syntheticTestData).toBe(true));
  for (const test of corpus.cases) {
    it(test.name, () => {
      const before = JSON.stringify(test.payload);
      let accepted = false;
      try {
        if (test.kind === "request") PredictionRequestSchema.parse(test.payload);
        else if (test.kind === "response") PredictionResponseSchema.parse(test.payload);
        else {
          const exchange = test.payload as { request: unknown; response: unknown };
          validateExchange(exchange.request, exchange.response);
        }
        accepted = true;
      } catch {
        accepted = false;
      }
      expect(accepted).toBe(test.valid);
      expect(JSON.stringify(test.payload)).toBe(before);
    });
  }
  for (const [name, shape] of [
    ["request", RequestShape],
    ["response", ResponseShape],
  ] as const) {
    it(`${name} schema exported from Zod has not drifted`, () => {
      const saved = JSON.parse(readFileSync(new URL(`${name}.schema.json`, directory), "utf8"));
      expect(saved).toEqual(z.toJSONSchema(shape));
    });
  }
});

describe("T02 — règles métier de routage", () => {
  const profile = (o: Partial<Parameters<typeof predictionRoute>[0]> = {}) => ({
    paymentCount: 0,
    trendDays: null,
    recentWindowPayments: 0,
    historicalWindowPayments: 0,
    coxApproved: false,
    detailedSegmentObservations: 0,
    categoryObservations: 0,
    ...o,
  });
  it("centralise la version et les seuils", () => {
    expect(PREDICTION_RULES_VERSION).toMatch(/^prediction-rules\//);
    expect(PREDICTION_RULES.minClientPaymentsForMedian).toBe(5);
    expect(PREDICTION_RULES.evolutionThresholdDays).toBe(7);
  });
  it("priorise la médiane à partir de cinq paiements", () =>
    expect(
      predictionRoute(
        profile({ paymentCount: 5, trendDays: 30, recentWindowPayments: 3, historicalWindowPayments: 3 }),
      ),
    ).toMatchObject({ method: "CLIENT_MEDIAN" }));
  it("utilise Cox seulement pour une évolution approuvée", () => {
    const p = profile({
      paymentCount: 4,
      trendDays: 8,
      recentWindowPayments: 3,
      historicalWindowPayments: 3,
      coxApproved: true,
    });
    expect(predictionRoute(p)).toMatchObject({ method: "COX" });
    expect(predictionRoute({ ...p, coxApproved: false })).toMatchObject({
      method: "APPROVED_FALLBACK",
      reason: "COX_NOT_APPROVED",
    });
  });
  it("replie les profils stables ou nouveaux", () => {
    expect(
      predictionRoute(
        profile({ paymentCount: 4, trendDays: 6, recentWindowPayments: 3, historicalWindowPayments: 3 }),
      ).method,
    ).toBe("APPROVED_FALLBACK");
    expect(predictionRoute(profile()).method).toBe("APPROVED_FALLBACK");
  });
  it("exige sept jours et deux fenêtres de trois paiements", () => {
    expect(
      predictionIsEvolving({ trendDays: 6.99, recentWindowPayments: 3, historicalWindowPayments: 3 }),
    ).toBe(false);
    expect(predictionIsEvolving({ trendDays: 7, recentWindowPayments: 3, historicalWindowPayments: 3 })).toBe(
      true,
    );
    expect(
      predictionIsEvolving({ trendDays: 14, recentWindowPayments: 2, historicalWindowPayments: 3 }),
    ).toBe(false);
  });
  it("normalise le segment catégorie × conditions", () => {
    expect(predictionNormalizeSegment("  License   ")).toBe("license");
    expect(predictionSegmentKey(" License ", " 30  days ")).toBe("license|30 days");
  });
  it("choisit les replis détaillé, catégorie puis global", () => {
    expect(predictionFallbackLevel({ detailedSegmentObservations: 5, categoryObservations: 5 })).toBe(
      "CATEGORY_PAYMENT_TERMS",
    );
    expect(predictionFallbackLevel({ detailedSegmentObservations: 4, categoryObservations: 5 })).toBe(
      "CATEGORY",
    );
    expect(predictionFallbackLevel({ detailedSegmentObservations: 4, categoryObservations: 4 })).toBe(
      "GLOBAL",
    );
  });
});

describe("T05 — parité Cox TypeScript", () => {
  it("applique S(t|x)=S0(t)^exp(beta.x)", () => {
    expect(coxSurvivalAt(0.5, 0)).toBe(0.5);
    expect(coxSurvivalAt(0.25, Math.log(2))).toBeCloseTo(0.0625);
  });
  it("retourne le premier support sous 0,5", () => {
    const curve = [
      { timeDays: 10, survival: 0.9 },
      { timeDays: 20, survival: 0.4 },
    ];
    expect(coxMedianFromCurve(curve, 0)).toBe(20);
    expect(() => coxMedianFromCurve(curve, Number.NaN)).toThrow("COX_PARITY_INPUT_INVALID");
  });
});

describe("T07 — intervalle P25–P75", () => {
  it("fige le niveau 50 % et les quantiles 25/75", () =>
    expect(PREDICTION_INTERVAL).toEqual({ lowerQuantile: 0.25, upperQuantile: 0.75, level: 0.5 }));
  it("valide une borne autour de la médiane et rejette une borne incohérente", () => {
    expect(
      predictionIntervalIsValid({ lower: "2026-11-10", upper: "2026-11-30", level: 0.5 }, "2026-11-20"),
    ).toBe(true);
    expect(
      predictionIntervalIsValid({ lower: "2026-11-30", upper: "2026-11-10", level: 0.5 }, "2026-11-20"),
    ).toBe(false);
    expect(predictionIntervalIsValid(null, "2026-11-20")).toBe(true);
  });
});
