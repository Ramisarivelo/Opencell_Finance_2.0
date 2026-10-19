import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import type { Problem } from "../core/types";
import { validatePca } from "../pca/validation";
import { columnLabel } from "./columns";
import { localizeMessage, localizeReason, localizeSource, problemMessage } from "./localize";

function translator(locale: "en" | "fr") {
  return createTranslator({ locale, messages: MESSAGES[locale], namespace: "cutoff" }) as never as Parameters<
    typeof localizeMessage
  >[0];
}

const en = translator("en");
const fr = translator("fr");

describe("messages du cut-off dans les deux langues", () => {
  it("traduit un contrôle par son code et ses paramètres", () => {
    const duplicate: Problem = {
      line: 3,
      code: "P13_DUPLICATE",
      severity: "bloquant",
      message: "doublon exact de la ligne 2",
      params: { first: 2 },
    };
    expect(problemMessage(en, duplicate)).toBe("exact duplicate of line 2");
    expect(problemMessage(fr, duplicate)).toBe("doublon exact de la ligne 2");
  });

  it("accorde le pluriel des lignes partageant un numéro de facture", () => {
    const shared: Problem = {
      line: 1,
      code: "P11_INVOICE_SHARED",
      severity: "avertissement",
      message: "",
      params: { lines: "2, 3", count: 2 },
    };
    expect(problemMessage(en, shared)).toBe("same invoice number as lines 2, 3 for another client");
    expect(problemMessage(fr, shared)).toBe(
      "même numéro de facture que les lignes 2, 3 pour un autre client",
    );
  });

  it("distingue l'écart de TVA bloquant (sans taux) de l'avertissement", () => {
    const warning: Problem = {
      line: 1,
      code: "V7_VAT_MISMATCH",
      severity: "avertissement",
      message: "",
      params: { rate: "20" },
    };
    expect(problemMessage(en, warning)).toContain("20%");
    expect(problemMessage(fr, warning)).toContain("20 %");
    const blocking: Problem = { ...warning, severity: "bloquant", params: undefined };
    expect(problemMessage(en, blocking)).toBe("VAT rate differs from the client reference");
  });

  it("rend les contrôles réels du moteur PCA dans la langue choisie", () => {
    const { problems } = validatePca([{ Client: "", "Montant HT": "100", Compte: "706" }], "2026-09-30");
    const codes = problems.map((p) => p.code);
    expect(codes).toContain("P1_CLIENT_MISSING");
    const missing = problems.find((p) => p.code === "P1_CLIENT_MISSING") as Problem;
    expect(problemMessage(en, missing)).toBe("client is required");
    expect(problemMessage(fr, missing)).toBe("client obligatoire");
  });

  it("garde le texte d'origine quand le code est inconnu", () => {
    const unknown: Problem = { line: 1, code: "X99", severity: "info", message: "texte inconnu" };
    expect(problemMessage(en, unknown)).toBe("texte inconnu");
  });

  it("traduit les motifs de quarantaine composés et les erreurs Pennylane", () => {
    expect(localizeReason(en, "période absente ou ambiguë (aucun intervalle de deux dates complet)")).toBe(
      "period missing or ambiguous (no complete interval of two dates)",
    );
    expect(
      localizeReason(en, "client absent : ligne non publiable ; Nom client non résolu dans le référentiel"),
    ).toBe("client missing: line cannot be published; Customer name not resolved in the reference");
    expect(localizeReason(fr, "périodicité non reconnue")).toBe("périodicité non reconnue");
    expect(localizeMessage(en, "Token Pennylane absent, expiré ou invalide.")).toBe(
      "Pennylane token missing, expired or invalid.",
    );
    expect(localizeMessage(en, "Ligne 12 : période invalide dans le libellé, dates laissées vides.")).toBe(
      "Line 12: invalid period in the label, dates left empty.",
    );
  });

  it("traduit les en-têtes de colonnes et les références de source", () => {
    expect(columnLabel(en, "Montant HT")).toBe("Amount excl. VAT");
    expect(columnLabel(fr, "Montant HT")).toBe("Montant HT");
    expect(columnLabel(en, "Colonne inconnue")).toBe("Colonne inconnue");
    expect(localizeSource(en, "Pennylane : 42 / ligne 3")).toBe("Pennylane: 42 / line 3");
    expect(localizeSource(fr, "Pennylane 2026-08-31 / ligne 7")).toBe("Pennylane : 2026-08-31 / ligne 7");
  });

  it("accorde les pluriels ICU", () => {
    expect(en("faeValidation.toast", { inserted: 1, superseded: 0 })).toBe(
      "FAE validated: 1 accrual written for Power BI.",
    );
    expect(fr("faeValidation.toast", { inserted: 3, superseded: 2 })).toBe(
      "FAE validée : 3 accruals écrits pour Power BI (2 lignes précédentes remplacées).",
    );
  });
});
