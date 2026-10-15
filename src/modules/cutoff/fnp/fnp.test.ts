import { describe, expect, it } from "vitest";
import { checkBalance } from "../core/journal";
import { engines } from "../engines";
import { applyFnp } from "./calc";
import { buildFnpJournal } from "./journal";
import { validateFnp } from "./validation";

const closingDate = "2026-09-30";
const row = {
  Description: "Honoraires",
  "N° compte": "622600",
  "Calcul HT": "15000/12*MOIS",
  "Taux TVA (%)": "20",
  "Code analytique": "FIN",
};
describe("FNP — calcul, validation et écriture", () => {
  it("reprend la formule MOIS et les trois blocs de l'écriture Python", () => {
    const computed = applyFnp([row], closingDate);
    expect(computed[0]["Montant HT"]).toBe("11250.00");
    const validation = validateFnp(computed, closingDate);
    expect(validation.hasBlocking).toBe(false);
    const journal = buildFnpJournal(computed, closingDate, validation);
    expect(journal.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ["4081", null, "13500.00"],
      ["622600", "11250.00", null],
      ["445860", "2250.00", null],
    ]);
    expect(checkBalance(journal.lines).balanced).toBe(true);
  });
  it("bloque un doublon ou une TVA forcée sans justification", () => {
    expect(validateFnp(applyFnp([row, row], closingDate), closingDate).hasBlocking).toBe(true);
    expect(
      validateFnp(applyFnp([{ ...row, "TVA forcée": "100" }], closingDate), closingDate).hasBlocking,
    ).toBe(true);
  });
  it("refuse un export d'écriture invalide", async () => {
    const computed = applyFnp([{ ...row, "Calcul HT": "1/0" }], closingDate);
    const validation = validateFnp(computed, closingDate);
    const journal = buildFnpJournal(computed, closingDate, validation);
    await expect(
      engines.FNP.exportWorkbook({
        computed,
        statuses: validation.statuses,
        journal,
        variant: "both",
        context: { month: "2026-09", closingDate },
        customColumns: [],
      }),
    ).rejects.toThrow("bloquée");
  });
});
