import { describe, expect, it } from "vitest";
import {
  ALERT_MESSAGE,
  filterRows,
  isNewInvoice,
  monthRelation,
  parseFrDate,
  refreshDue,
  rowVisual,
  segmentCounts,
  sortRows,
  summarize,
  syncAgeLabel,
} from "./row-state";
import type { OverdueRow } from "./types";

const TODAY = "2026-10-15";

function row(over: Partial<OverdueRow>): OverdueRow {
  return {
    invoiceId: "1",
    invoiceNumber: "F-1",
    customer: "Orange Business",
    currency: "EUR",
    invoiceDate: "2026-07-01",
    dueDate: "2026-08-01",
    total: "100",
    remaining: "100",
    lines: [],
    daysPastDue: 75,
    agingBucket: "61–90 jours",
    treatment: "À traiter",
    expectedDate: "2026-10-01",
    revision: 0,
    validatedBy: null,
    validatedAt: null,
    firstSeenAt: "2026-10-01T00:00:00.000Z",
    isNew: false,
    ...over,
  };
}

describe("monthRelation / rowVisual", () => {
  it("compare le mois de la date attendue au mois en cours", () => {
    expect(monthRelation("2026-09-30", TODAY)).toBe("past");
    expect(monthRelation("2026-10-01", TODAY)).toBe("current");
    expect(monthRelation("2026-10-31", TODAY)).toBe("current");
    expect(monthRelation("2026-11-01", TODAY)).toBe("future");
    expect(monthRelation("2025-12-31", "2026-01-01")).toBe("past");
  });

  it("contour pour le mois en cours, alerte avant le mois en cours, rien après", () => {
    expect(rowVisual({ treatment: "Traité", expectedDate: "2026-10-28", today: TODAY })).toMatchObject({
      ring: true,
      alert: false,
      alertMessage: null,
    });
    expect(rowVisual({ treatment: "À traiter", expectedDate: "2026-09-30", today: TODAY })).toMatchObject({
      ring: false,
      alert: true,
      alertMessage: ALERT_MESSAGE,
    });
    expect(rowVisual({ treatment: "Traité", expectedDate: "2026-12-01", today: TODAY })).toMatchObject({
      ring: false,
      alert: false,
    });
  });

  it("une date passée du mois en cours n'est pas une alerte", () => {
    expect(rowVisual({ treatment: "À traiter", expectedDate: "2026-10-02", today: TODAY }).alert).toBe(false);
  });
});

describe("niveau d'alerte et saisie", () => {
  const level = (expectedDate: string, today = TODAY) =>
    rowVisual({ treatment: "À traiter", expectedDate, today }).alertLevel;
  it("avertissement le mois précédent, danger avant, rien ensuite", () => {
    expect(level("2026-09-10")).toBe("warning");
    expect(level("2026-08-31")).toBe("danger");
    expect(level("2026-10-31")).toBeNull();
    expect(level("2025-12-30", "2026-01-05")).toBe("warning");
  });
  it("lit une date française", () => {
    expect(parseFrDate("05/11/2026")).toBe("2026-11-05");
    expect(parseFrDate(" 5-1-2027 ")).toBe("2027-01-05");
    expect(parseFrDate("31/02/2026")).toBeNull();
    expect(parseFrDate("2026-11-05")).toBeNull();
  });
});

describe("isNewInvoice", () => {
  const base = {
    initialSyncAt: "2026-10-01T10:00:00.000Z",
    validated: false,
    nowMs: Date.parse("2026-10-15T10:00:00Z"),
  };
  it("nouvelle : apparue après la première synchronisation, récente, non traitée", () => {
    expect(isNewInvoice({ ...base, firstSeenAt: "2026-10-14T10:00:00.000Z" })).toBe(true);
  });
  it("jamais pour la première synchronisation, ni une facture traitée ou ancienne", () => {
    expect(isNewInvoice({ ...base, firstSeenAt: "2026-10-01T09:59:00.000Z" })).toBe(false);
    expect(isNewInvoice({ ...base, firstSeenAt: "2026-10-14T10:00:00.000Z", validated: true })).toBe(false);
    expect(isNewInvoice({ ...base, firstSeenAt: "2026-10-02T10:00:00.000Z" })).toBe(false);
    expect(isNewInvoice({ ...base, initialSyncAt: null, firstSeenAt: "2026-10-14T10:00:00.000Z" })).toBe(
      false,
    );
  });
});

describe("tri, segments, filtres", () => {
  const rows = [
    row({ invoiceId: "1", invoiceNumber: "F-1", treatment: "Traité", dueDate: "2026-06-01" }),
    row({ invoiceId: "2", invoiceNumber: "F-2", dueDate: "2026-08-01" }),
    row({ invoiceId: "3", invoiceNumber: "F-3", dueDate: "2026-09-01", isNew: true }),
    row({ invoiceId: "4", invoiceNumber: "F-10", dueDate: "2026-08-01", customer: "Télécom Été" }),
  ];

  it("À traiter d'abord, nouvelles en tête, puis échéance la plus ancienne", () => {
    expect(sortRows(rows).map((r) => r.invoiceId)).toEqual(["3", "2", "4", "1"]);
  });

  it("compte les segments", () => {
    expect(segmentCounts(rows)).toEqual({ "À traiter": 3, Traité: 1, Toutes: 4 });
  });

  it("filtre par segment et recherche insensible à la casse et aux accents", () => {
    expect(filterRows(rows, "Traité", "").map((r) => r.invoiceId)).toEqual(["1"]);
    expect(filterRows(rows, "Toutes", "telecom ete").map((r) => r.invoiceId)).toEqual(["4"]);
    expect(filterRows(rows, "À traiter", "f-1").map((r) => r.invoiceId)).toEqual(["4"]);
  });
});

describe("summarize", () => {
  it("totaux, À traiter et tranches d'ancienneté", () => {
    const summary = summarize([
      row({ invoiceId: "1", remaining: "100.50", agingBucket: "1–30 jours" }),
      row({ invoiceId: "2", remaining: "200", treatment: "Traité", agingBucket: "1–30 jours" }),
      row({ invoiceId: "3", remaining: "50", agingBucket: ">180 jours", currency: "USD" }),
    ]);
    expect(summary.count).toBe(3);
    expect(summary.total[0]).toEqual({ currency: "EUR", amount: "300.50", count: 2 });
    expect(summary.todoCount).toBe(2);
    expect(summary.todo.find((t) => t.currency === "EUR")?.amount).toBe("100.50");
    expect(summary.otherCurrencies).toBe(true);
    expect(summary.buckets[0]).toEqual({ bucket: "1–30 jours", count: 2, amount: "300.50" });
    expect(summary.buckets[4].count).toBe(1);
  });
});

describe("fraîcheur", () => {
  const now = Date.parse("2026-10-15T10:00:00Z");
  it("libellé « mis à jour il y a … »", () => {
    expect(syncAgeLabel(null, now)).toBe("jamais synchronisé");
    expect(syncAgeLabel("2026-10-15T09:59:50Z", now)).toBe("mis à jour à l’instant");
    expect(syncAgeLabel("2026-10-15T09:57:00Z", now)).toBe("mis à jour il y a 3 min");
    expect(syncAgeLabel("2026-10-15T07:00:00Z", now)).toBe("mis à jour il y a 3 h");
    expect(syncAgeLabel("2026-10-12T09:00:00Z", now)).toBe("mis à jour il y a 3 jours");
  });
  it("synchronisation due au-delà de 3 minutes", () => {
    expect(refreshDue(null, now)).toBe(true);
    expect(refreshDue("2026-10-15T09:58:00Z", now)).toBe(false);
    expect(refreshDue("2026-10-15T09:56:00Z", now)).toBe(true);
  });
});
