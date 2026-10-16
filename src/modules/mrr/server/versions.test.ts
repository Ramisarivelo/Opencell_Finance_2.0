import { beforeAll, describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { createTestDb } from "@/lib/db/testing";
import { deriveActuals } from "../engine/actuals";
import { planClosingChange } from "../engine/closing";
import { inversePatch, planEdit } from "../engine/edit";
import type { MrrContent } from "../engine/model";
import {
  applyPatch,
  createMrr,
  discardDraft,
  duplicateVersion,
  listVersions,
  loadVersion,
  movementHistory,
  renameVersion,
  replaceDraftContent,
  validateVersion,
} from "./repository";

const actor = "test@example.test";

function invoice(month: string, amount: string): FactRevenueLine {
  return {
    invoiceId: `F-${month}`,
    invoiceLineId: "1",
    endCustomer: "Acme",
    billableCustomer: "Acme SAS",
    shortCode: "AC",
    longCode: "SU-ACME-01",
    project: "Plateforme",
    revenueCategory: "Licensing",
    revenueSubCategory: "License Enterprise",
    vatRate: "0.2",
    invoiceDate: `${month}-28`,
    accrualDate: null,
    periodStartDate: `${month}-01`,
    periodEndDate: `${month}-28`,
    dueDate: null,
    datePaid: null,
    paymentTerms: null,
    paymentStatus: null,
    baseAmountExVat: amount,
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: null,
    source: null,
    period: `${month}-01`,
    periodMonth: month,
    mrr: amount,
  };
}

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
      values: Object.fromEntries(
        ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"].map((m) => [
          m,
          "100.00",
        ]),
      ),
    },
  ],
  ps: [],
};

describe("versions multiples et brouillons", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    db = await createTestDb();
  });
  const create = (label?: string) =>
    createMrr(db, {
      closingMonth: "2026-02",
      content,
      origin: "import",
      actualsSource: "import",
      actor,
      summary: "Test",
      label,
    });

  it("accepte plusieurs brouillons pour un même mois, les numérote et libère l'emplacement à la suppression", async () => {
    const first = await create();
    const second = await create("Hypothèses prudentes");
    expect(first.mrrId).toBe(second.mrrId);
    expect([first.number, second.number]).toEqual([1, 2]);
    const copy = await duplicateVersion(db, { versionId: first.versionId, actor, label: "Copie" });
    expect(copy.number).toBe(3);
    await discardDraft(db, { versionId: second.versionId, actor });
    const versions = await listVersions(db);
    const mine = versions.filter((v) => v.mrrId === first.mrrId);
    expect(mine.map((v) => v.number).sort()).toEqual([1, 3]);
    expect(mine.find((v) => v.number === 3)?.label).toBe("Copie");
    // Le numéro libéré n'est pas réutilisé tant qu'une version plus récente existe, et créer reste possible.
    const again = await create();
    expect(again.number).toBe(4);
    await renameVersion(db, { versionId: again.versionId, label: "Renommée", actor });
    expect((await loadVersion(db, again.versionId))?.version.label).toBe("Renommée");
  });

  it("indique la clôture effective et les indicateurs clés de chaque version", async () => {
    const made = await create();
    const row = (await listVersions(db)).find((v) => v.id === made.versionId);
    expect(row?.closingMonth).toBe("2026-02");
    expect(row?.closingMrr).toBe("100.00");
    expect(row?.lineCount).toBe(1);
  });

  it("garde l'historique d'un mouvement par identité et mois, avec avant / après", async () => {
    const made = await create();
    const data = await loadVersion(db, made.versionId);
    if (!data) throw new Error("absente");
    const line = data.lines[0];
    const plan = planEdit(
      {
        scenarioId: data.scenarios[0].id,
        lines: data.lines,
        horizon: data.horizon,
        closingMonth: data.closingMonth,
      },
      {
        kind: "movement",
        action: "add",
        type: "Upsell",
        lineId: line.id,
        month: "2026-04",
        amount: "40",
        scope: "future",
      },
    );
    await applyPatch(db, {
      versionId: made.versionId,
      revision: data.version.revision,
      patch: plan.patch,
      actor: "alice@example.test",
      kind: "mrr.edit",
      summary: plan.summary,
      meta: { ...plan.meta, scenarioCode: "BC" },
    });
    const history = await movementHistory(db, made.mrrId, {
      client: "acme",
      projectCode: "SU-ACME-01",
      product: "License Enterprise",
      month: "2026-04",
      type: "Upsell",
    });
    expect(history).toHaveLength(1);
    expect(history[0].actor).toBe("alice@example.test");
    expect(history[0].meta?.after).toBe("40.00");
    expect(history[0].meta?.identity.projectName).toBe("Plateforme");
    expect(await movementHistory(db, made.mrrId, { month: "2026-05" })).toHaveLength(0);
  });

  it("annule une édition (nouvelle ligne + mouvement) avec le patch inverse", async () => {
    const made = await create();
    const before = await loadVersion(db, made.versionId);
    if (!before) throw new Error("absente");
    const scenarioId = before.scenarios[0].id;
    const plan = planEdit(
      { scenarioId, lines: before.lines, horizon: before.horizon, closingMonth: before.closingMonth },
      {
        kind: "movement",
        action: "add",
        type: "New",
        lineId: null,
        newLine: {
          client: "Nouveau Client",
          projectCode: "SU-NEW-01",
          projectName: "Projet neuf",
          product: "SaaS Hosting",
          frequency: "Monthly",
          vatPercent: "20",
        },
        month: "2026-04",
        amount: "700",
        scope: "future",
      },
    );
    const applied = await applyPatch(db, {
      versionId: made.versionId,
      revision: before.version.revision,
      patch: plan.patch,
      actor,
      kind: "mrr.edit",
      summary: plan.summary,
      meta: { ...plan.meta, scenarioCode: "BC" },
    });
    const after = await loadVersion(db, made.versionId);
    expect(after?.lines).toHaveLength(2);
    expect(after?.lines.find((l) => l.client === "Nouveau Client")?.projectName).toBe("Projet neuf");
    const inverse = inversePatch(before.lines, plan.patch, applied.ids);
    await applyPatch(db, {
      versionId: made.versionId,
      revision: applied.revision,
      patch: inverse,
      actor,
      kind: "mrr.undo",
      summary: "Annulation",
    });
    const restored = await loadVersion(db, made.versionId);
    expect(restored?.lines).toHaveLength(1);
    expect(restored?.lines[0].values).toEqual(before.lines[0].values);
  });

  it("refuse de supprimer une version validée mais permet de l'archiver puis d'en créer une nouvelle", async () => {
    const made = await create();
    const validated = await validateVersion(db, {
      versionId: made.versionId,
      revision: 1,
      actor,
    });
    await expect(discardDraft(db, { versionId: validated.id, actor })).rejects.toThrow("brouillon");
    const next = await duplicateVersion(db, { versionId: validated.id, actor });
    expect((await loadVersion(db, next.versionId))?.version.status).toBe("DRAFT");
  });

  it("change la clôture d'un brouillon : réels recalculés, valeurs prévisionnelles écrasées signalées", async () => {
    const made = await create();
    const data = await loadVersion(db, made.versionId);
    if (!data) throw new Error("absente");
    // Prévision saisie en mars (clôture actuelle : février) …
    const facts = [invoice("2026-01", "100.00"), invoice("2026-02", "100.00"), invoice("2026-03", "180.00")];
    const plan = planClosingChange(data, "2026-03", facts);
    expect(plan.direction).toBe("later");
    expect(plan.becomesActual).toEqual(["2026-03"]);
    // … remplacée par la facture réelle de mars (100 → 180).
    expect(plan.overwrittenCount).toBe(1);
    expect(plan.overwritten[0]).toMatchObject({ month: "2026-03", before: "100.00", after: "180.00" });
    const result = await replaceDraftContent(db, {
      versionId: made.versionId,
      expectedRevision: 1,
      content: plan.content,
      origin: "import",
      actualsSource: "fact_revenue",
      closingMonth: "2026-03",
      actor,
      kind: "version.closing",
      summary: "Clôture",
    });
    const after = await loadVersion(db, result.versionId);
    expect(after?.closingMonth).toBe("2026-03");
    expect(after?.lines[0].values["2026-03"]).toBe("180.00");
    expect(after?.lines[0].projectName).toBe("Plateforme");
    // Retour en arrière : février redevient la clôture, les valeurs sont conservées et modifiables.
    const back = planClosingChange(after as NonNullable<typeof after>, "2026-02", null);
    expect(back.direction).toBe("earlier");
    expect(back.becomesForecast).toEqual(["2026-03"]);
    expect(back.content.lines[0].values["2026-03"]).toBe("180.00");
    // Sans instantané, repousser la clôture est refusé avec un message clair.
    expect(() => planClosingChange(after as NonNullable<typeof after>, "2026-04", null)).toThrow(
      "Fact_Revenue",
    );
  });

  it("dérive le nom de projet des factures", () => {
    const actuals = deriveActuals([invoice("2026-01", "10.00")], {
      closingMonth: "2026-01",
      fromMonth: "2025-12",
    });
    expect(actuals.licensing[0].projectName).toBe("Plateforme");
  });
});
