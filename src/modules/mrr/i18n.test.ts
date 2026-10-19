import { describe, expect, it } from "vitest";
import { mrrT } from "./i18n";

describe("messages du module MRR : résolution dans les deux langues", () => {
  it("résout des messages représentatifs en anglais et en français", () => {
    const en = mrrT("en");
    const fr = mrrT("fr");
    expect(en("sheet.form.submitShiftAmount")).toBe("Shift and change the amount");
    expect(fr("sheet.form.submitShiftAmount")).toBe("Décaler et modifier le montant");
    expect(en("sheet.history.title")).toBe("History");
    expect(fr("sheet.history.title")).toBe("Historique");
  });

  it("applique les pluriels ICU dans chaque langue", () => {
    expect(mrrT("en")("sheet.list.count", { count: 1 })).toBe("1 movement");
    expect(mrrT("en")("sheet.list.count", { count: 3 })).toBe("3 movements");
    expect(mrrT("fr")("sheet.list.count", { count: 1 })).toBe("1 mouvement");
    expect(mrrT("fr")("sheet.list.count", { count: 3 })).toBe("3 mouvements");
  });

  it("gère l'élision française dans l'étiquette de décalage", () => {
    expect(mrrT("fr")("edit.shiftRange", { from: "avril", to: "juin 2026", elide: "yes" })).toBe(
      "d'avril à juin 2026",
    );
    expect(mrrT("en")("edit.shiftRange", { from: "April", to: "June 2026", elide: "no" })).toBe(
      "from April to June 2026",
    );
  });
});
