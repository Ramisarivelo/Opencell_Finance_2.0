import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import { makeFormat } from "@/lib/core/format";
import { issueText } from "./issue-text";

function setup(locale: "en" | "fr") {
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "billing" });
  return { t: t as unknown as Parameters<typeof issueText>[0], f: makeFormat(locale) };
}

const residual = {
  code: "RESIDUAL_MRR",
  message: "message d'origine",
  params: { label: "Acme / Licence", amount: "12.5", month: "2026-10" },
};

describe("issueText", () => {
  it("rend une anomalie du moteur dans chaque langue", () => {
    const en = setup("en");
    const fr = setup("fr");
    expect(issueText(en.t, en.f, residual)).toBe(
      "Acme / Licence: residual MRR (12.50 € over Oct 2026) generated; check it in the MRR.",
    );
    expect(issueText(fr.t, fr.f, residual)).toContain("résidu de MRR (12,50 € sur oct. 2026)");
  });

  it("gère le pluriel et les sélections ICU", () => {
    const en = setup("en");
    const fr = setup("fr");
    const delay = { code: "DELAY_FROM_HISTORY", message: "", params: { label: "Acme", days: 1 } };
    expect(issueText(en.t, en.f, delay)).toContain("(1 day)");
    expect(issueText(fr.t, fr.f, delay)).toContain("(1 j)");
    const mode = { code: "UNKNOWN_BILLING_MODE", message: "", params: { label: "A", mode: "" } };
    expect(issueText(en.t, en.f, mode)).toContain("(empty)");
    const anchor = {
      code: "ANCHOR_FROM_INVOICES",
      message: "",
      params: {
        label: "A",
        mode: "Quarterly",
        date: "2026-01-15",
        inferenceKind: "period",
        start: "2026-01-15",
        end: "2026-04-14",
        months: 3,
      },
    };
    expect(issueText(en.t, en.f, anchor)).toContain("period billed from 15/01/2026 to 14/04/2026 (3 months)");
    expect(issueText(fr.t, fr.f, anchor)).toContain("période facturée du 15/01/2026 au 14/04/2026 (3 mois)");
  });

  it("anomalies de lecture : message par code, sans paramètres", () => {
    const en = setup("en");
    expect(issueText(en.t, en.f, { code: "INVALID_EXTENSION", message: "x" })).toBe(
      "Unsupported format: an .xlsx file is expected.",
    );
    expect(issueText(en.t, en.f, { code: "UNKNOWN_BILLING_MODE", message: "x" })).toBe(
      "Unknown billing frequency; value kept.",
    );
  });

  it("code inconnu : message d'origine", () => {
    const en = setup("en");
    expect(issueText(en.t, en.f, { code: "NOPE", message: "Message brut" })).toBe("Message brut");
  });
});
