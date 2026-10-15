import Decimal from "decimal.js";
import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import {
  accountText,
  cell,
  cleanText,
  dateOrNull,
  frDay,
  isBlank,
  parseDate,
  parseInvoiceDate,
  pd,
  rowIsEmpty,
  toDec,
} from "../core/parsing";
import type { Problem, Row, RowStatus, Severity, ValidationResult } from "../core/types";
import { computeCcaRow, periodDays } from "./calc";
import {
  CCA_EXPENSE_ACCOUNT_PATTERN,
  CCA_FORCE_ENABLED,
  CCA_LONG_PERIOD_DAYS,
  CCA_MIN_INVOICE_DATE,
  CCA_REJECT_NEGATIVE_HT,
} from "./schema";

/** Validation métier CCA, règles K1 à K14 (`cutoff/cca_validation.py`). */

export type CcaValidationConfig = {
  expenseAccountPattern?: string;
  longPeriodDays?: number;
  minInvoiceDate?: string;
  forceEnabled?: boolean;
  rejectNegativeHt?: boolean;
  controlTolerance?: string;
};

function text(value: unknown): string {
  return isBlank(value) ? "" : cleanText(value);
}

function problem(line: number, code: string, severity: Severity, message: string): Problem {
  return { line, code, severity, message };
}

/** Format Python `{:.2f}` d'un Decimal (arrondi au pair du contexte par défaut). */
function fixed2(value: Dec): string {
  return pd(value).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
}

function decimalOrError(value: unknown): { value: Dec | null; invalid: boolean } {
  try {
    return { value: toDec(value), invalid: false };
  } catch {
    return { value: null, invalid: true };
  }
}

export function validateCca(
  rows: Row[],
  closingDate: unknown,
  config: CcaValidationConfig = {},
): ValidationResult {
  let cutoff: IsoDate | null;
  try {
    cutoff = parseDate(closingDate);
  } catch (error) {
    throw new Error(`Date de clôture invalide : ${(error as Error).message}`);
  }
  if (cutoff === null) throw new Error("La date de clôture est obligatoire.");
  const close = cutoff;
  // `re.fullmatch` : le motif doit couvrir tout le compte.
  const accountPattern = new RegExp(`^(?:${config.expenseAccountPattern ?? CCA_EXPENSE_ACCOUNT_PATTERN})$`);
  const longPeriod = config.longPeriodDays ?? CCA_LONG_PERIOD_DAYS;
  const minInvoice = dateOrNull(config.minInvoiceDate) ?? CCA_MIN_INVOICE_DATE;
  const forceEnabled = config.forceEnabled ?? CCA_FORCE_ENABLED;
  const rejectNegative = config.rejectNegativeHt ?? CCA_REJECT_NEGATIVE_HT;
  const tolerance = pd(config.controlTolerance ?? "0.01");
  const problems: Problem[] = [];
  const statuses: RowStatus[] = [];
  const duplicates = new Map<string, number>();

  rows.forEach((row, index) => {
    const line = index + 1;
    if (rowIsEmpty(row)) {
      statuses.push("vide");
      return;
    }
    const found: Problem[] = [];
    const supplier = text(cell(row, "Fournisseur", "Fournisseurs"));
    const analytic = text(cell(row, "Analytique", "Code analytique"));
    const account = accountText(cell(row, "N° compte", "Compte", "Numéro de compte"));

    if (!supplier) found.push(problem(line, "K1_SUPPLIER_MISSING", "bloquant", "fournisseur obligatoire"));

    const parsedAmount = decimalOrError(cell(row, "Montant HT", "HT", "Total HT"));
    const amount = parsedAmount.value;
    if (parsedAmount.invalid)
      found.push(problem(line, "K2_AMOUNT_INVALID", "bloquant", "montant HT invalide"));
    if (amount === null && !parsedAmount.invalid) {
      found.push(problem(line, "K2_AMOUNT_INVALID", "bloquant", "montant HT obligatoire et numérique"));
    } else if (amount !== null) {
      if (amount.lt(0) && rejectNegative) {
        found.push(problem(line, "K2_AMOUNT_NEGATIVE", "bloquant", "montant HT négatif interdit"));
      } else if (amount.isZero()) {
        found.push(
          problem(
            line,
            "K2_AMOUNT_ZERO",
            "avertissement",
            "montant HT égal à zéro : aucune écriture générée",
          ),
        );
      }
    }

    // Le code analytique est facultatif pour une CCA.
    if (!accountPattern.test(account)) {
      const message =
        account === "486"
          ? "le compte 486 est ajouté automatiquement ; saisissez un compte de charge de classe 6"
          : "numéro de compte de charge invalide : un compte de classe 6 est attendu";
      found.push(problem(line, "K4_ACCOUNT_INVALID", "bloquant", message));
    }

    const start = dateOrNull(cell(row, "Date début", "Début"));
    const end = dateOrNull(cell(row, "Date fin", "Fin"));
    if (start === null || end === null) {
      found.push(
        problem(line, "K5_PERIOD_INVALID", "bloquant", "dates début et fin obligatoires et valides"),
      );
    } else if (start > end) {
      found.push(problem(line, "K6_PERIOD_REVERSED", "bloquant", "date début postérieure à la date fin"));
    }

    const computed = computeCcaRow(row, close, { forceEnabled });
    const retained = computed.cca;
    if (start !== null && end !== null && start <= end) {
      if (end <= close && retained !== null && retained.isZero()) {
        found.push(problem(line, "K7_NO_CCA", "info", "période terminée à la clôture : sans CCA"));
      }
      if (start > close) {
        found.push(problem(line, "K8_CCA_FULL", "info", "début après la clôture : CCA égal à 100 % du HT"));
      }
      const days = periodDays(start, end);
      if (days > longPeriod) {
        found.push(
          problem(
            line,
            "K9_LONG_PERIOD",
            "avertissement",
            `période de ${days} jours supérieure au seuil de ${longPeriod} jours`,
          ),
        );
      }
    }

    const invoiceRaw = cell(row, "Date facture");
    const invoice = parseInvoiceDate(isBlank(invoiceRaw) ? null : invoiceRaw);
    if (invoice.kind === "invalide") {
      found.push(
        problem(line, "K10_INVOICE_INVALID", "bloquant", "date facture invalide (date ou FNP attendue)"),
      );
    } else if (invoice.kind === "vide") {
      found.push(problem(line, "K10_INVOICE_MISSING", "avertissement", "date facture non renseignée"));
    } else if (invoice.kind === "fnp") {
      found.push(problem(line, "K10_INVOICE_FNP", "info", "date facture FNP"));
    } else if (invoice.date < minInvoice) {
      found.push(
        problem(
          line,
          "K10_INVOICE_TOO_OLD",
          "avertissement",
          `date facture aberrante (${frDay(invoice.date)})`,
        ),
      );
    } else if (invoice.date > close) {
      found.push(
        problem(line, "K10_INVOICE_AFTER_CUTOFF", "avertissement", "date facture postérieure à la clôture"),
      );
    }

    const forcedRaw = cell(row, "CCA forcé", "CCA force", "CCA forcé (manuel)");
    if (forceEnabled && !isBlank(forcedRaw)) {
      const parsedForced = decimalOrError(forcedRaw);
      const forced = parsedForced.value;
      if (parsedForced.invalid)
        found.push(problem(line, "K11_FORCE_INVALID", "bloquant", "CCA forcé invalide"));
      if (forced !== null && amount !== null) {
        if (forced.lt(0) || forced.gt(amount)) {
          found.push(
            problem(
              line,
              "K11_FORCE_RANGE",
              "bloquant",
              `CCA forcé (${fixed2(forced)}) hors de l'intervalle 0 à HT (${fixed2(amount)})`,
            ),
          );
        } else if (isBlank(cell(row, "Note", "Notes", "Justification"))) {
          found.push(
            problem(
              line,
              "K11_FORCE_NOTE_MISSING",
              "bloquant",
              "une note justifiant le CCA forcé est obligatoire",
            ),
          );
        } else {
          const calculatedText = computed.ccaCalcule === null ? "indisponible" : fixed2(computed.ccaCalcule);
          found.push(
            problem(line, "K11_FORCE_APPLIED", "avertissement", `CCA forcé (calculé : ${calculatedText})`),
          );
        }
      }
    }

    const invoiceKey = invoice.kind === "date" ? invoice.date : invoice.kind;
    const duplicateKey = JSON.stringify([
      supplier.toLowerCase(),
      invoiceKey,
      start,
      end,
      amount === null ? null : amount.toString(),
      account,
      analytic.toLowerCase(),
    ]);
    const first = duplicates.get(duplicateKey);
    if (first !== undefined) {
      found.push(problem(line, "K12_DUPLICATE", "bloquant", `doublon exact de la ligne ${first}`));
    } else {
      duplicates.set(duplicateKey, line);
    }

    if (computed.ccaCalcule !== null) {
      const rawControl = cell(row, "CCA fichier", "CCA import", "CCA source");
      if (!isBlank(rawControl)) {
        const control = decimalOrError(rawControl).value;
        if (control === null || control.minus(computed.ccaCalcule).abs().gt(tolerance)) {
          found.push(
            problem(
              line,
              "K14_CONTROL_MISMATCH",
              "avertissement",
              "écart entre le CCA du fichier et le CCA recalculé",
            ),
          );
        }
      }
      const rawRatio = cell(row, "Prorata fichier", "Prorata import", "Prorata source");
      if (!isBlank(rawRatio)) {
        const ratio = decimalOrError(rawRatio).value;
        if (
          ratio === null ||
          ratio
            .minus(computed.prorata as Dec)
            .abs()
            .gt("0.0001")
        ) {
          found.push(
            problem(
              line,
              "K14_CONTROL_MISMATCH",
              "avertissement",
              "écart entre le prorata du fichier et le prorata recalculé",
            ),
          );
        }
      }
    }

    let status: RowStatus;
    if (found.some((item) => item.severity === "bloquant")) status = "invalide";
    else if (retained?.isZero()) status = "sans_cca";
    else if (found.some((item) => item.severity === "avertissement")) status = "valide_avertissement";
    else status = "valide";
    problems.push(...found);
    statuses.push(status);
  });

  return { problems, statuses, hasBlocking: problems.some((item) => item.severity === "bloquant") };
}
