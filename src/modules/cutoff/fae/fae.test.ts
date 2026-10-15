import { expect, it } from "vitest";
import { applyFae } from "./calc";
import { validateFae } from "./validation";

it("bloque un client sans TVA connue et accepte son complément explicite", () => {
  const input = { Client: "Nouveau client", "Montant HT": "100", "N° compte": "706" };
  const missing = applyFae([input], {});
  expect(missing[0].TVA).toBeNull();
  expect(validateFae(missing, "2026-09-30", {}).hasBlocking).toBe(true);
  const completed = applyFae([{ ...input, "TVA %": "20" }], {});
  expect(completed[0].TVA).toBe("20.00");
  expect(validateFae(completed, "2026-09-30", {}).hasBlocking).toBe(false);
});
