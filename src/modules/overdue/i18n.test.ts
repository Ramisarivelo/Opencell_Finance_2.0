import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import { errorText, OverdueError } from "./errors";
import { bucketKey, SEGMENT_KEY, syncAge } from "./row-state";
import { AGING_BUCKETS } from "./types";

const tr = (locale: "en" | "fr"): ((key: string, values?: Record<string, string | number>) => string) =>
  createTranslator({ locale, messages: MESSAGES[locale], namespace: "overdue" }) as never;

describe("module Factures en retard : messages", () => {
  it("pluriels et arguments dans les deux langues", () => {
    expect(tr("en")("success.validated", { count: 1 })).toBe("1 date validated, available in Power BI.");
    expect(tr("en")("success.validated", { count: 3 })).toBe("3 dates validated, available in Power BI.");
    expect(tr("fr")("success.validated", { count: 3 })).toBe("3 dates validées, disponibles dans Power BI.");
    expect(tr("en")("grid.suggested", { days: 60 })).toBe("suggested: due date + 60 d");
    expect(tr("fr")("grid.suggested", { days: 60 })).toBe("proposé : échéance + 60 j");
  });

  it("fraîcheur de la synchronisation", () => {
    const now = Date.parse("2026-10-15T10:00:00Z");
    const age = syncAge("2026-10-12T09:00:00Z", now);
    expect(tr("en")(`sync.age.${age.kind}`, { count: age.count })).toBe("updated 3 days ago");
    expect(tr("fr")(`sync.age.${age.kind}`, { count: age.count })).toBe("mis à jour il y a 3 jours");
  });

  it("segments, tranches et erreurs métier traduits", () => {
    expect(tr("en")(`segments.${SEGMENT_KEY["À traiter"]}`)).toBe("To process");
    expect(tr("en")(`aging.buckets.${bucketKey(AGING_BUCKETS[4])}`)).toBe(">180 days");
    const error = new OverdueError("beforeInvoice", "fr", { invoice: "F-1" });
    expect(errorText(tr("en"), error, "x")).toBe("Expected date is earlier than the date of invoice F-1.");
    expect(errorText(tr("fr"), error, "x")).toBe("Date attendue antérieure à la facture F-1.");
    expect(errorText(tr("en"), new Error("boom"), "fallback")).toBe("fallback");
  });
});
