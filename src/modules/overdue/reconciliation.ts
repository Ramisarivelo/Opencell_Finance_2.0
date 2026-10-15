import { D } from "@/lib/core/money";
import { legacyRecord } from "./edits";
import { businessDate } from "./rules";
import type {
  Correction,
  OverdueLine,
  OverdueSnapshot,
  ReconciliationRow,
  ReconciliationStatus,
} from "./types";

/**
 * Rapprochement en lecture seule (port de `overdue_reconciliation.reconcile`) :
 * les dates enregistrées sont restaurées sur la nouvelle extraction, les
 * données sources sont actualisées et les écarts signalés.
 */

const SIGNATURE_FIELDS = [
  "Invoice Line ID",
  "Invoice date",
  "Due date",
  "Billable customer",
  "Currency",
  "Amount Incl VAT",
  "Base Amount Ex VAT",
] as const;
const AMOUNTS = new Set<string>(["Amount Incl VAT", "Base Amount Ex VAT"]);

function canonical(value: unknown): string {
  if (value === null || value === undefined || (typeof value === "number" && Number.isNaN(value))) return "";
  return String(value);
}

function linesSignature(rows: Record<string, unknown>[]): string[] {
  return rows
    .map((row) =>
      JSON.stringify(
        SIGNATURE_FIELDS.map((field) =>
          AMOUNTS.has(field) ? new D(String(row[field])).toFixed() : canonical(row[field]),
        ),
      ),
    )
    .sort();
}

function sameSignature(a: Record<string, unknown>[], b: Record<string, unknown>[]): boolean {
  const left = linesSignature(a);
  const right = linesSignature(b);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export type Reconciliation = {
  frame: OverdueLine[];
  report: ReconciliationRow[];
  revisions: Record<string, number>;
};

export function reconcile(snapshot: OverdueSnapshot, corrections: Correction[]): Reconciliation {
  if (snapshot.complete !== true) {
    throw new Error("Rapprochement refusé : extraction complète non confirmée.");
  }
  const company = String(snapshot.companyId);
  const saved = new Map(
    corrections.filter((c) => String(c.companyId) === company).map((c) => [c.invoiceId, c]),
  );
  const revisions: Record<string, number> = {};
  for (const [key, correction] of saved) revisions[key] = correction.revision;
  const reference = businessDate(snapshot.asOfDate);
  if (reference === null) throw new Error("Date de référence du rapprochement invalide.");

  const frame = snapshot.rows.map((row) => ({ ...row }));
  const groups = new Map<string, OverdueLine[]>();
  for (const row of frame) {
    const group = groups.get(row.invoiceId);
    if (group) group.push(row);
    else groups.set(row.invoiceId, [row]);
  }
  const report: ReconciliationRow[] = [];
  const present = new Set<string>();
  for (const invoice of [...groups.keys()].sort()) {
    const group = groups.get(invoice) as OverdueLine[];
    present.add(invoice);
    const correction = saved.get(invoice);
    const reasons: string[] = [];
    let status: ReconciliationStatus = "Nouvelle / non traitée";
    let restored: string | null = null;
    if (correction) {
      restored = businessDate(correction.expectedDate);
      if (restored === null) throw new Error(`Date enregistrée invalide pour la facture ${invoice}.`);
      for (const row of group) row.expectedDate = restored;
      status = "Déjà traitée";
      const previous = correction.source;
      if (!sameSignature(previous.lines ?? [], group.map(legacyRecord))) {
        reasons.push("Échéance, facture, client, devise, montants ou lignes modifiés depuis la validation");
      }
      const current = snapshot.balances.find((b) => String(b.invoiceId) === invoice);
      const oldBalances = previous.balance ?? [];
      if (oldBalances.length > 0 && current) {
        const old = new D(String(oldBalances[0]["Remaining Amount with VAT"]));
        const now = new D(current.remaining);
        if (!now.eq(old)) {
          reasons.push(
            now.lt(old) ? "Solde restant diminué (paiement partiel possible)" : "Solde restant augmenté",
          );
        }
      }
      const latestInvoiceDate = group.reduce(
        (max, row) => (row.invoiceDate > max ? row.invoiceDate : max),
        "",
      );
      if (restored < latestInvoiceDate) {
        reasons.push(
          "Date sauvegardée antérieure à la nouvelle date de facture : corriger avant enregistrement/export",
        );
      }
      if (reasons.length > 0) status = "À vérifier";
    }
    const expired = restored !== null && restored < reference;
    if (expired) reasons.push("Prévision dépassée ; date conservée sans report automatique");
    report.push({
      invoiceId: invoice,
      invoiceNumber: String(group[0].invoiceNumber),
      status,
      restoredDate: restored,
      expired,
      reason: reasons.join(" ; "),
    });
  }
  // Absence ≠ paiement : seule une preuve explicite et cohérente permet ce statut.
  for (const invoice of [...saved.keys()].filter((key) => !present.has(key)).sort()) {
    const observed = snapshot.invoiceStates[invoice];
    const paid = observed !== undefined && observed.paidConfirmed === true;
    report.push({
      invoiceId: invoice,
      invoiceNumber: observed ? observed.number : invoice,
      status: paid ? "Payée confirmée" : "Absente / à vérifier",
      restoredDate: businessDate((saved.get(invoice) as Correction).expectedDate),
      expired: false,
      reason: paid
        ? "Paiement confirmé par Pennylane ; historique conservé"
        : "Absente des retards exploitables ; aucune conclusion de paiement ni suppression",
    });
  }
  return { frame, report, revisions };
}
