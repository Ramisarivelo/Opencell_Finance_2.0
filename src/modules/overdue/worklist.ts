import type { IsoDate } from "@/lib/core/dates";
import { datesByInvoice } from "./edits";
import { businessDate, DEFAULT_RULE_DAYS, expectedDate } from "./rules";
import type { OriginEntry, OverdueLine, QueueRow, ReconciliationRow, WorkView } from "./types";

/**
 * File de travail et propositions locales (port de `overdue_worklist`) : rien
 * n'est écrit dans l'historique avant « Enregistrer ».
 */

export function worklist(
  frame: OverdueLine[],
  revisions: Record<string, number>,
  report: ReconciliationRow[],
  reference: IsoDate,
): QueueRow[] {
  const reasons = new Map(report.map((row) => [row.invoiceId, row.reason]));
  const seen = new Set<string>();
  const queue: QueueRow[] = [];
  for (const row of frame) {
    if (seen.has(row.invoiceId)) continue;
    seen.add(row.invoiceId);
    const date = businessDate(row.expectedDate);
    queue.push({
      invoiceId: row.invoiceId,
      invoiceNumber: row.invoiceNumber,
      expectedDate: row.expectedDate,
      status: Object.hasOwn(revisions, row.invoiceId) ? "Déjà traitées" : "À traiter",
      reason: reasons.get(row.invoiceId) ?? "",
      expired: date !== null && date < reference,
    });
  }
  return queue;
}

export function visibleIds(queue: QueueRow[], view: WorkView): Set<string> {
  const selected = view === "Toutes" ? queue : queue.filter((row) => row.status === view);
  return new Set(selected.map((row) => row.invoiceId));
}

export type ProposalPreview = {
  invoiceId: string;
  invoiceNumber: string;
  oldDate: IsoDate;
  newDate: IsoDate;
  reason: string;
};

/** Règle « échéance + N jours » appliquée aux factures ciblées, avec aperçu par facture. */
export function propose(
  frame: OverdueLine[],
  ids: Set<string>,
  days: number,
): { proposed: OverdueLine[]; preview: ProposalPreview[] } {
  const preview: ProposalPreview[] = [];
  const seen = new Set<string>();
  const proposed = frame.map((row) => {
    if (!ids.has(row.invoiceId)) return row;
    const next = { ...row, expectedDate: expectedDate(row.dueDate, days) };
    if (!seen.has(row.invoiceId)) {
      seen.add(row.invoiceId);
      preview.push({
        invoiceId: row.invoiceId,
        invoiceNumber: row.invoiceNumber,
        oldDate: row.expectedDate,
        newDate: next.expectedDate,
        reason: `Échéance + ${days} jours`,
      });
    }
    return next;
  });
  return { proposed, preview };
}

/**
 * Saisies manuelles par facture (port de `merge_manual`) : une date saisie
 * depuis une vue filtrée s'applique à toutes les lignes de la facture.
 */
export function mergeManual(
  frame: OverdueLine[],
  edits: Record<string, string>,
): { frame: OverdueLine[]; changed: Set<string> } {
  const changed = new Set<string>();
  const dates = new Map<string, IsoDate | null>();
  for (const [invoice, value] of Object.entries(edits)) {
    dates.set(invoice, businessDate(value));
    changed.add(invoice);
  }
  const result = frame.map((row) =>
    dates.has(row.invoiceId) ? { ...row, expectedDate: dates.get(row.invoiceId) as IsoDate } : row,
  );
  return { frame: result, changed };
}

/** Factures éligibles à la règle : non enregistrées et non saisies à la main. */
export function eligibleForRule(
  frame: OverdueLine[],
  revisions: Record<string, number>,
  origins: Record<string, OriginEntry>,
): Set<string> {
  return new Set(
    frame
      .map((row) => row.invoiceId)
      .filter((id) => !Object.hasOwn(revisions, id) && origins[id]?.[0] !== "manual"),
  );
}

export type PendingChange = {
  invoiceId: string;
  invoiceNumber: string;
  oldDate: IsoDate | undefined;
  newDate: IsoDate;
  reason: string;
};

/** Modifications en attente d'enregistrement, par facture, par rapport à la dernière base enregistrée. */
export function pendingChanges(
  frame: OverdueLine[],
  baseline: OverdueLine[],
  origins: Record<string, OriginEntry>,
): PendingChange[] {
  const before = datesByInvoice(baseline);
  const seen = new Set<string>();
  const out: PendingChange[] = [];
  for (const row of frame) {
    if (seen.has(row.invoiceId)) continue;
    seen.add(row.invoiceId);
    const oldDate = before.get(row.invoiceId);
    if (oldDate === row.expectedDate) continue;
    const origin = origins[row.invoiceId];
    out.push({
      invoiceId: row.invoiceId,
      invoiceNumber: row.invoiceNumber,
      oldDate,
      newDate: row.expectedDate,
      reason: origin?.[0] === "rule" ? `Échéance + ${origin[1]} jours` : "Saisie manuelle",
    });
  }
  return out;
}

/**
 * Origines à enregistrer : une facture jamais validée garde sa date par
 * défaut (règle 60 jours) ou une saisie manuelle si la date a été modifiée.
 */
export function saveOrigins(
  validated: OverdueLine[],
  sourceRows: OverdueLine[],
  revisions: Record<string, number>,
  origins: Record<string, OriginEntry>,
): Record<string, OriginEntry> {
  const result: Record<string, OriginEntry> = { ...origins };
  const defaults = datesByInvoice(sourceRows);
  for (const [invoice, date] of datesByInvoice(validated)) {
    if (Object.hasOwn(revisions, invoice) || Object.hasOwn(result, invoice)) continue;
    result[invoice] = date === defaults.get(invoice) ? ["rule", DEFAULT_RULE_DAYS] : ["manual", null];
  }
  return result;
}
