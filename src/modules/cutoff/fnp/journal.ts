import { D } from "@/lib/core/money";
import { checkBalance, sourceLine } from "../core/journal";
import type { JournalLine, JournalResult, Row, ValidationResult } from "../core/types";
export function buildFnpJournal(rows: Row[], date: string, validation: ValidationResult): JournalResult {
  const retained = rows
    .map((row, position) => ({ row, position }))
    .filter(({ position }) => ["valide", "valide_avertissement"].includes(validation.statuses[position]));
  const base = (row: Row, position: number): Omit<JournalLine, "account" | "debit" | "credit"> => ({
    date,
    journalCode: "SIT",
    pieceLabel: `FNP ${Number(date.slice(5, 7))}`,
    lineLabel: row.Description ?? "",
    family: null,
    category: null,
    sourceLine: sourceLine(row, position + 1),
    position,
  });
  const lines: JournalLine[] = retained.map(({ row, position }) => ({
    ...base(row, position),
    account: "4081",
    debit: null,
    credit: row.TTC,
  }));
  lines.push(
    ...retained.map(({ row, position }) => ({
      ...base(row, position),
      account: row["N° compte"] ?? "",
      debit: row["Montant HT"],
      credit: null,
      family: "Destination P&L",
      category: row["Code analytique"] || null,
    })),
  );
  const vat = retained.reduce((sum, { row }) => sum.plus(row.TVA ?? "0"), new D(0));
  if (!vat.isZero())
    lines.push({
      date,
      journalCode: "SIT",
      pieceLabel: `FNP ${Number(date.slice(5, 7))}`,
      lineLabel: "TVA sur FNP",
      account: "445860",
      debit: vat.toFixed(2),
      credit: null,
      family: null,
      category: null,
      sourceLine: null,
      position: null,
    });
  const blocked = validation.hasBlocking || !checkBalance(lines).balanced;
  return {
    lines,
    hasBlocking: blocked,
    exportAllowed: !blocked,
    excludedLines: rows.map((_, i) => i + 1).filter((i) => !retained.some((r) => r.position === i - 1)),
    sourceLineCount: rows.length,
    retainedLineCount: retained.length,
  };
}
