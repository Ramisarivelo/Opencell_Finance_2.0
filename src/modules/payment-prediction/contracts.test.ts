import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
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
