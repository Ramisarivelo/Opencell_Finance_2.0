import { describe, expect, it } from "vitest";
import { snapshot } from "./test-fixtures";
import type { ReconciliationRow } from "./types";
import { eligibleForRule, mergeManual, pendingChanges, propose, visibleIds, worklist } from "./worklist";

// Port de legacy/tests/test_overdue_worklist.py.

async function twoInvoices() {
  const s = await snapshot();
  return [...s.rows, ...s.rows.map((r) => ({ ...r, invoiceId: "2" }))];
}

describe("file de travail", () => {
  it("filtres et ciblage conservent toutes les lignes d'une facture", async () => {
    const frame = await twoInvoices();
    const report: ReconciliationRow[] = [
      {
        invoiceId: "1",
        invoiceNumber: "OPEN-1",
        status: "À vérifier",
        restoredDate: null,
        expired: false,
        reason: "Solde modifié",
      },
    ];
    const queue = worklist(frame, { "1": 1 }, report, "2027-01-01");
    expect(visibleIds(queue, "À traiter")).toEqual(new Set(["2"]));
    expect(visibleIds(queue, "Déjà traitées")).toEqual(new Set(["1"]));
    expect(visibleIds(queue, "Toutes")).toEqual(new Set(["1", "2"]));
    expect(queue[0]).toMatchObject({ reason: "Solde modifié", expired: true });

    const { proposed, preview } = propose(frame, new Set(["2"]), 90);
    expect(proposed.filter((r) => r.invoiceId === "1")).toEqual(frame.filter((r) => r.invoiceId === "1"));
    expect(proposed.filter((r) => r.invoiceId === "2").every((r) => r.expectedDate === "2026-10-30")).toBe(
      true,
    );
    expect(preview).toHaveLength(1);
    expect(preview[0]).toMatchObject({
      oldDate: "2026-09-30",
      newDate: "2026-10-30",
      reason: "Échéance + 90 jours",
    });

    // Une saisie depuis une vue filtrée s'applique à la facture entière.
    const { frame: updated, changed } = mergeManual(frame, { "2": "2028-01-01" });
    expect(changed).toEqual(new Set(["2"]));
    expect(updated.filter((r) => r.invoiceId === "2").every((r) => r.expectedDate === "2028-01-01")).toBe(
      true,
    );
    expect(updated.filter((r) => r.invoiceId === "1")).toEqual(frame.filter((r) => r.invoiceId === "1"));
  });

  it("protège les dates enregistrées ou saisies du recalcul", async () => {
    const frame = await twoInvoices();
    expect(eligibleForRule(frame, { "1": 1 }, {})).toEqual(new Set(["2"]));
    expect(eligibleForRule(frame, {}, { "2": ["manual", null] })).toEqual(new Set(["1"]));
    expect(eligibleForRule(frame, {}, { "2": ["rule", 30] })).toEqual(new Set(["1", "2"]));
  });

  it("un délai hors plage laisse la grille intacte", async () => {
    const frame = await twoInvoices();
    expect(() => propose(frame, new Set(["1"]), 10 ** 9)).toThrow(/plage de dates/);
  });

  it("liste les modifications en attente avec leur motif", async () => {
    const frame = await twoInvoices();
    const ruled = propose(frame, new Set(["2"]), 30).proposed;
    const edited = mergeManual(ruled, { "1": "2028-01-01" }).frame;
    expect(pendingChanges(edited, frame, { "1": ["manual", null], "2": ["rule", 30] })).toEqual([
      {
        invoiceId: "1",
        invoiceNumber: "OPEN-1",
        oldDate: "2026-09-30",
        newDate: "2028-01-01",
        reason: "Saisie manuelle",
      },
      {
        invoiceId: "2",
        invoiceNumber: "OPEN-1",
        oldDate: "2026-09-30",
        newDate: "2026-08-31",
        reason: "Échéance + 30 jours",
      },
    ]);
  });
});
