import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import {
  accountText,
  cell,
  cleanText,
  dateOrNull,
  isBlank,
  parseAmount,
  parseDate,
  pd,
  rowIsEmpty,
} from "../core/parsing";
import type { Problem, Row, RowStatus, Severity, ValidationResult } from "../core/types";
import { computePcaRow } from "./calc";
import { ALLOWED_PCA_REVENUE_ACCOUNTS } from "./schema";

/** Validation métier PCA, règles P1 à P13 et P15 (`cutoff/pca_validation.py`). */

export type PcaValidationConfig = {
  allowedRevenueAccounts?: readonly string[];
  checkInvoiceMonth?: boolean;
  controlTolerance?: string;
};

function text(value: unknown): string {
  return isBlank(value) ? "" : cleanText(value);
}

function problem(
  line: number,
  code: string,
  severity: Severity,
  message: string,
  params?: Problem["params"],
): Problem {
  return params ? { line, code, severity, message, params } : { line, code, severity, message };
}

function invoiceMultiple(invoice: string): boolean {
  if (!invoice || invoice.toLowerCase() === "fae") return false;
  return invoice.includes("+") || (invoice.match(/F-\d{6}-\d+/gi) ?? []).length > 1;
}

function invoiceAfterCutoff(invoice: string, cutoff: IsoDate): boolean {
  const match = /F-(\d{4})(\d{2})-/i.exec(invoice);
  if (!match) return false;
  return `${match[1]}-${match[2]}` > cutoff.slice(0, 7);
}

export function validatePca(
  rows: Row[],
  closingDate: unknown,
  config: PcaValidationConfig = {},
): ValidationResult {
  let cutoff: IsoDate | null;
  try {
    cutoff = parseDate(closingDate);
  } catch (error) {
    throw new Error(`Date de clôture invalide : ${(error as Error).message}`);
  }
  if (cutoff === null) throw new Error("La date de clôture est obligatoire.");
  const allowed = new Set((config.allowedRevenueAccounts ?? ALLOWED_PCA_REVENUE_ACCOUNTS).map(accountText));
  const tolerance = pd(config.controlTolerance ?? "0.01");
  const problems: Problem[] = [];
  const statuses: RowStatus[] = [];
  const duplicates = new Map<string, number>();
  const invoiceClients = new Map<string, { line: number; client: string }[]>();

  // Première passe : numéros partagés, indépendamment de l'ordre d'affichage (P11).
  rows.forEach((row, index) => {
    const invoice = text(cell(row, "N° facture"));
    const client = text(cell(row, "Client"));
    if (invoice && invoice.toLowerCase() !== "fae") {
      const key = invoice.toLowerCase();
      invoiceClients.set(key, [...(invoiceClients.get(key) ?? []), { line: index + 1, client }]);
    }
  });

  rows.forEach((row, index) => {
    const line = index + 1;
    if (rowIsEmpty(row)) {
      statuses.push("vide");
      return;
    }
    const found: Problem[] = [];
    const client = text(cell(row, "Client"));
    const invoice = text(cell(row, "N° facture"));
    if (!client) found.push(problem(line, "P1_CLIENT_MISSING", "bloquant", "client obligatoire"));

    let amount: Dec | null = null;
    let invalidAmount = false;
    try {
      amount = parseAmount(cell(row, "Montant HT"));
    } catch {
      invalidAmount = true;
      found.push(problem(line, "P2_AMOUNT_INVALID", "bloquant", "montant HT invalide"));
    }
    if (amount === null && !invalidAmount) {
      found.push(problem(line, "P2_AMOUNT_INVALID", "bloquant", "montant HT obligatoire et numérique"));
    } else if (amount !== null) {
      if (amount.lt(0))
        found.push(problem(line, "P3_AMOUNT_NEGATIVE", "avertissement", "montant HT négatif"));
      else if (amount.isZero()) {
        found.push(
          problem(
            line,
            "P3_AMOUNT_ZERO",
            "avertissement",
            "montant HT égal à zéro : aucune écriture générée",
          ),
        );
      }
    }

    const account = accountText(cell(row, "Compte"));
    if (!allowed.has(account)) {
      found.push(problem(line, "P5_ACCOUNT_INVALID", "bloquant", "compte de produit non autorisé"));
    }

    const start = dateOrNull(cell(row, "Date début"));
    const end = dateOrNull(cell(row, "Date fin"));
    if (start === null || end === null) {
      found.push(problem(line, "P6_DATE_INVALID", "bloquant", "dates début et fin obligatoires et valides"));
    } else if (start > end) {
      found.push(problem(line, "P7_PERIOD_REVERSED", "bloquant", "date début postérieure à la date fin"));
    }

    if (!invoice)
      found.push(problem(line, "P8_INVOICE_MISSING", "avertissement", "numéro de facture absent"));
    else if (invoiceMultiple(invoice)) {
      found.push(
        problem(line, "P8_INVOICE_MULTIPLE", "avertissement", "plusieurs numéros de facture dans la cellule"),
      );
    }

    if (start !== null && end !== null && start <= end) {
      if (end <= (cutoff as IsoDate)) {
        found.push(problem(line, "P9_NO_PCA", "info", "période terminée à la clôture : sans PCA"));
      } else if (start > (cutoff as IsoDate)) {
        found.push(problem(line, "P10_PCA_FULL", "info", "début après la clôture : PCA égal à 100 % du HT"));
      }
    }

    const shared =
      invoice && invoice.toLowerCase() !== "fae" ? (invoiceClients.get(invoice.toLowerCase()) ?? []) : [];
    const others = shared
      .filter((other) => other.line !== line && other.client.toLowerCase() !== client.toLowerCase())
      .map((other) => other.line);
    if (others.length) {
      found.push(
        problem(
          line,
          "P11_INVOICE_SHARED",
          "avertissement",
          `même numéro de facture que la/les ligne(s) ${others.join(", ")} pour un autre client`,
          { lines: others.join(", "), count: others.length },
        ),
      );
    }

    if (config.checkInvoiceMonth && invoice && invoiceAfterCutoff(invoice, cutoff as IsoDate)) {
      found.push(
        problem(line, "P12_INVOICE_AFTER_CUTOFF", "avertissement", "numéro de facture daté après la clôture"),
      );
    }

    const duplicateKey = JSON.stringify([
      client.toLowerCase(),
      invoice.toLowerCase(),
      amount === null ? null : amount.toString(),
      text(cell(row, "Code analytique")).toLowerCase(),
      start,
      end,
    ]);
    const first = duplicates.get(duplicateKey);
    if (first !== undefined) {
      found.push(problem(line, "P13_DUPLICATE", "bloquant", `doublon exact de la ligne ${first}`, { first }));
    } else {
      duplicates.set(duplicateKey, line);
    }

    const computed = computePcaRow(row, cutoff);
    const control = cell(row, "Contrôle");
    if (!isBlank(control) && computed.pcaBilan !== null) {
      let value: Dec | null = null;
      try {
        value = parseAmount(control);
      } catch {
        value = null;
      }
      if (value === null || value.minus(computed.pcaBilan).abs().gt(tolerance)) {
        found.push(
          problem(
            line,
            "P15_CONTROL_MISMATCH",
            "avertissement",
            "écart entre le PCA du fichier et le PCA recalculé",
          ),
        );
      }
    }

    let status: RowStatus;
    if (found.some((item) => item.severity === "bloquant")) status = "invalide";
    else if (computed.pcaBilan?.isZero()) status = "sans_pca";
    else if (found.some((item) => item.severity === "avertissement")) status = "valide_avertissement";
    else status = "valide";
    problems.push(...found);
    statuses.push(status);
  });

  return { problems, statuses, hasBlocking: problems.some((item) => item.severity === "bloquant") };
}
