import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import type { MrrContent } from "../engine/model";
import { journalText } from "../journal-text";
import { createMrr, duplicateVersion, listChanges, type MrrError, validateVersion } from "./repository";

const actor = "test@example.test";

const content: MrrContent = {
  horizon: { start: "2025-12", end: "2026-12" },
  scenarios: [{ key: "BC", code: "BC", label: "Board - Forecast" }],
  lines: [
    {
      scenarioKey: "BC",
      client: "Acme",
      projectCode: "SU-ACME-01",
      projectName: "Plateforme",
      product: "License Enterprise",
      frequency: "Monthly",
      vatPercent: "20",
      origin: "import",
      values: Object.fromEntries(["2025-12", "2026-01", "2026-02", "2026-03"].map((m) => [m, "100.00"])),
    },
  ],
  ps: [],
};

describe("journal bilingue et erreurs traduites", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    db = await createTestDb();
  });

  it("garde un résumé français et un message structuré rendu dans la langue demandée", async () => {
    const made = await createMrr(db, {
      closingMonth: "2026-02",
      content,
      origin: "import",
      actualsSource: "import",
      actor,
      summary: "Import du classeur ; mois réels alignés sur Fact_Revenue",
      msg: { code: "mrr.importAligned" },
    });
    const data = await validateVersion(db, {
      versionId: made.versionId,
      revision: 1,
      actor,
      note: "OK",
    });
    await duplicateVersion(db, { versionId: data.id, actor });
    const entries = await listChanges(db, made.mrrId);
    const byKind = (kind: string) => {
      const entry = entries.find((e) => e.kind === kind);
      if (!entry) throw new Error(`entrée absente : ${kind}`);
      return entry;
    };
    const validate = byKind("version.validate");
    expect(validate.summary).toBe("Version v1 validée — OK");
    expect(journalText(validate, "fr")).toBe("Version v1 validée — OK");
    expect(journalText(validate, "en")).toBe("Version v1 validated — OK");
    const draft = byKind("version.draft");
    expect(journalText(draft, "fr")).toBe("Brouillon v2 créé depuis la version v1");
    expect(journalText(draft, "en")).toBe("Draft v2 created from version v1");
    const create = byKind("mrr.create");
    expect(journalText(create, "en")).toBe("Workbook import; actual months aligned with Fact_Revenue");
    expect(journalText(create, "fr")).toBe(create.summary);
  });

  it("traduit les erreurs du dépôt, le français restant la langue par défaut", async () => {
    const made = await createMrr(db, {
      closingMonth: "2026-03",
      content,
      origin: "import",
      actualsSource: "import",
      actor,
      summary: "Test",
    });
    await validateVersion(db, { versionId: made.versionId, revision: 1, actor });
    const attempt = (lang?: "en" | "fr") =>
      validateVersion(db, { versionId: made.versionId, revision: 2, actor, lang }).catch((e: unknown) => e);
    const fr = (await attempt()) as MrrError;
    const en = (await attempt("en")) as MrrError;
    expect(fr.message).toBe("Seul un brouillon peut être validé.");
    expect(en.message).toBe("Only a draft can be validated.");
    expect(en.code).toBe("LOCKED");
  });
});
