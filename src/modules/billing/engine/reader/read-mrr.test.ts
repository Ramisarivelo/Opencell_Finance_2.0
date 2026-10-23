import { describe, expect, it } from "vitest";
import { validateNumericFields } from "./read-mrr";
import type { Observation } from "./types";

function observation(amountRaw: Observation["amountRaw"], sourceBlock = "Upsell"): Observation {
  return {
    sourceSheet: "Sales - Funnel",
    sourceRow: 253,
    sourceCell: "U253",
    sourceBlock,
    amountRaw,
    amount: null,
  } as Observation;
}

describe("validateNumericFields", () => {
  it("une cellule vide vaut 0, en alerte non bloquante", () => {
    const empty = observation(null);
    const issues = validateNumericFields([empty]);
    expect(empty.amount).toBe("0");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: "MISSING_AMOUNT",
      severity: "WARNING",
      blocking: false,
      cell: "U253",
    });
  });

  it("un texte reste bloquant et n'est pas converti", () => {
    const text = observation("n/a");
    const issues = validateNumericFields([text]);
    expect(text.amount).toBeNull();
    expect(issues[0]).toMatchObject({ code: "INVALID_AMOUNT", severity: "ERROR", blocking: true });
  });

  it("un montant valide ne produit aucune anomalie", () => {
    expect(validateNumericFields([observation(1200)])).toEqual([]);
  });
});
