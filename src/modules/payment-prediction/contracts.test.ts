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
  predictionNormalizeCategory,
  predictionRoute,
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
const coxParity = JSON.parse(readFileSync(new URL("cox-parity.json", directory), "utf8")) as {
  syntheticTestData: boolean;
  quantile: number;
  timeDays: number[];
  baselineCumulativeHazard: number[];
  linearPredictors: number[];
  expectedSurvival: number[][];
  expectedMedianDays: (number | null)[];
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

describe("T06 — routage médiane client, catégorie et global", () => {
  const profile = (o: Partial<Parameters<typeof predictionRoute>[0]> = {}) => ({
    paymentCount: 0,
    categoryObservations: 0,
    ...o,
  });
  it("centralise la version et les seuils", () => {
    expect(PREDICTION_RULES_VERSION).toMatch(/^prediction-rules\//);
    expect(PREDICTION_RULES.minClientPaymentsForMedian).toBe(5);
    expect(PREDICTION_RULES.minCategoryObservations).toBe(5);
  });
  it("priorise la médiane à partir de cinq paiements", () =>
    expect(predictionRoute(profile({ paymentCount: 5 })).method).toBe("CLIENT_MEDIAN"));
  it("utilise la catégorie seule dès cinq observations, sans routage Cox", () => {
    expect(predictionRoute(profile({ paymentCount: 4, categoryObservations: 5 })).method).toBe(
      "CATEGORY_MEDIAN",
    );
    expect(predictionRoute(profile({ paymentCount: 0, categoryObservations: 5 })).method).toBe(
      "CATEGORY_MEDIAN",
    );
  });
  it("normalise le nom de la catégorie", () => {
    expect(predictionNormalizeCategory("  License   ")).toBe("license");
  });
  it("choisit les replis catégorie puis global", () => {
    expect(predictionFallbackLevel({ categoryObservations: 5 })).toBe("CATEGORY");
    expect(predictionFallbackLevel({ categoryObservations: 4 })).toBe("GLOBAL");
    expect(predictionRoute(profile({ paymentCount: 4, categoryObservations: 4 }))).toMatchObject({
      method: "GLOBAL_MEDIAN",
      reason: "INSUFFICIENT_CATEGORY_HISTORY",
    });
  });
});

describe("T05 — parité Cox TypeScript", () => {
  it("s'aligne sur le fixture partagé Python pour les courbes et P50", () => {
    expect(coxParity.syntheticTestData).toBe(true);
    const baseline = coxParity.baselineCumulativeHazard.map((value) => Math.exp(-value));
    for (const [index, linearPredictor] of coxParity.linearPredictors.entries()) {
      const curve = coxParity.timeDays.map((timeDays, point) => ({
        timeDays,
        survival: baseline[point],
      }));
      const survival = curve.map((point) => coxSurvivalAt(point.survival, linearPredictor));
      survival.forEach((value, point) => {
        expect(value).toBeCloseTo(coxParity.expectedSurvival[index][point], 12);
      });
      expect(coxMedianFromCurve(curve, linearPredictor)).toBe(coxParity.expectedMedianDays[index]);
    }
  });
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
