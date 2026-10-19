import { describe, expect, it } from "vitest";
import type { ForecastRow } from "../engine/forecast/types";
import {
  applyEdits,
  diffCount,
  effectiveForecasts,
  explorerItems,
  isCellEdited,
  pruneEdits,
  queryItems,
  resetCell,
  resetRow,
  rowId,
  setCell,
  totalExVat,
  validateCell,
} from "./explorer-logic";
import { parseSettings, selectedScenarios, stepStates } from "./steps";

function row(over: Partial<ForecastRow>): ForecastRow {
  return {
    scenario: "BC",
    decisionId: "d1",
    status: "READY",
    endCustomer: "ACME",
    billableCustomer: "ACME SA",
    periodStartDate: "2026-11-01",
    baseAmountExVat: "100.00",
    vatRate: "0.2",
    amountVat: "20.00",
    amountIncVat: "120.00",
    note: null,
    dueDate: "2026-12-01",
    datePaymentExpected: "2026-12-05",
    ...over,
  } as ForecastRow;
}
const a = row({});
const b = row({
  decisionId: "d2",
  scenario: "MC",
  endCustomer: "Zeta",
  baseAmountExVat: "50.00",
  periodStartDate: "2026-12-01",
});

describe("explorateur : édition", () => {
  it("valide montant, taux, dates", () => {
    expect(validateCell("baseAmountExVat", "12,345")).toEqual({ ok: true, value: "12.35" });
    expect(validateCell("baseAmountExVat", "abc")).toEqual({ ok: false, error: "amount" });
    expect(validateCell("baseAmountExVat", "")).toEqual({ ok: false, error: "required" });
    expect(validateCell("vatRate", "1.5")).toEqual({ ok: false, error: "rate" });
    expect(validateCell("dueDate", "2026-13-40")).toEqual({ ok: false, error: "date" });
    expect(validateCell("datePaymentExpected", "2026-10-01", a)).toEqual({
      ok: false,
      error: "dateBeforeInvoice",
    });
    expect(validateCell("note", "  hi ")).toEqual({ ok: true, value: "hi" });
    expect(validateCell("endCustomer", "x")).toEqual({ ok: false, error: "required" });
  });

  it("compteur de diff, recalcul TVA/TTC, remise à zéro par cellule et par ligne", () => {
    let edits = setCell({}, a, "baseAmountExVat", "200.00");
    edits = setCell(edits, a, "note", "relance");
    edits = setCell(edits, b, "dueDate", "2027-01-01");
    expect(diffCount(edits)).toEqual({ rows: 2, cells: 3 });
    const applied = applyEdits(a, edits[rowId(a)]);
    expect(applied.amountVat).toBe("40.00");
    expect(applied.amountIncVat).toBe("240.00");
    expect(isCellEdited(edits[rowId(a)], "amountVat")).toBe(true);
    expect(isCellEdited(edits[rowId(a)], "dueDate")).toBe(false);
    edits = resetCell(edits, rowId(a), "note");
    expect(diffCount(edits).cells).toBe(2);
    // Revenir à la valeur d'origine retire la modification.
    edits = setCell(edits, a, "baseAmountExVat", "100.00");
    expect(edits[rowId(a)]).toBeUndefined();
    edits = resetRow(edits, rowId(b));
    expect(diffCount(edits)).toEqual({ rows: 0, cells: 0 });
  });

  it("applique les modifications aux prévisions et élague après régénération", () => {
    const forecasts = { BC: [a], MC: [b] };
    const edits = setCell(setCell({}, a, "note", "x"), b, "note", "y");
    expect(effectiveForecasts(forecasts, edits).BC[0].note).toBe("x");
    expect(Object.keys(pruneEdits(edits, { BC: [a] }))).toEqual([rowId(a)]);
  });

  it("distingue les lignes d'une même décision", () => {
    const twin = row({});
    const forecasts = { BC: [a, twin] };
    const items = explorerItems(forecasts, {});
    expect(new Set(items.map((i) => i.id)).size).toBe(2);
    const edits = setCell({}, twin, "note", "x");
    expect(effectiveForecasts(forecasts, edits).BC.map((r) => r.note)).toEqual([null, "x"]);
  });

  it("filtre, trie et totalise", () => {
    const items = explorerItems({ BC: [a], MC: [b] }, {});
    const none = { scenario: "", customer: "", status: "", month: "" };
    expect(queryItems(items, { ...none, scenario: "MC" }, null)).toHaveLength(1);
    expect(queryItems(items, { ...none, customer: "zet" }, null)[0].row.endCustomer).toBe("Zeta");
    expect(queryItems(items, { ...none, month: "2026-12" }, null)).toHaveLength(1);
    expect(queryItems(items, none, { key: "baseAmountExVat", dir: "asc" })[0].row.baseAmountExVat).toBe(
      "50.00",
    );
    expect(totalExVat(items)).toBe("150.00");
  });
});

describe("étapes", () => {
  const ok = { hasSource: true, closingValid: true, computed: true, blockingCount: 0, selectedScenarios: 2 };
  it("verrouille tant que l'étape précédente n'est pas terminée", () => {
    expect(stepStates({ ...ok, hasSource: false }).locked).toEqual({
      source: false,
      check: true,
      settings: true,
      generate: true,
    });
    expect(stepStates({ ...ok, blockingCount: 3 }).locked).toMatchObject({ check: false, settings: true });
    expect(stepStates({ ...ok, closingValid: false }).complete.source).toBe(false);
    expect(stepStates({ ...ok, selectedScenarios: 0 }).locked.generate).toBe(true);
    expect(stepStates(ok).locked).toEqual({ source: false, check: false, settings: false, generate: false });
  });

  it("réglages : relecture sûre et sélection de scénarios", () => {
    expect(parseSettings(null, ["BC"])).toMatchObject({
      scenarios: "all",
      paymentDelayMode: "customer",
      strict: true,
    });
    expect(
      parseSettings({ scenarios: ["BC", "ZZ"], paymentDelayMode: "global", strict: false }, ["BC", "MC"]),
    ).toEqual({
      scenarios: ["BC"],
      paymentDelayMode: "global",
      strict: false,
    });
    expect(
      selectedScenarios({ scenarios: "all", paymentDelayMode: "customer", strict: true }, ["BC", "MC"]),
    ).toEqual(["BC", "MC"]);
    expect(
      selectedScenarios({ scenarios: ["MC"], paymentDelayMode: "customer", strict: true }, ["BC", "MC"]),
    ).toEqual(["MC"]);
  });
});
