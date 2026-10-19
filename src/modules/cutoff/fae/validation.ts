import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { accountText, isBlank, parseLooseDate, rowIsEmpty, toDec } from "../core/parsing";
import type { Problem, Row, RowStatus, Severity, ValidationResult } from "../core/types";
import { type VatReferential, vatRateFor } from "../core/vat";
import { faeEligibility, faeRate } from "./calc";
import { ALLOWED_FAE_REVENUE_ACCOUNTS } from "./schema";

/** Validation FAE, règles V1 à V12 (`cutoff/validation.py`). */

export type FaeValidationConfig = {
  allowedRevenueAccounts?: readonly string[];
  allowNegativeAmounts?: boolean;
  /**
   * Sévérité d'un taux saisi différent du référentiel (V7). L'ancienne
   * application bloquait (référentiel `clients_vat.csv` maintenu à la main) ;
   * le référentiel est désormais déduit de Fact_Revenue et la colonne « TVA % »
   * sert de forçage : l'application passe « avertissement ».
   */
  vatMismatchSeverity?: Severity;
};

function text(value: unknown): string {
  return isBlank(value) ? "" : String(value).trim();
}

/** `normalize_client` : majuscules, espaces normalisés. */
export function normalizeClient(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/ /g, " ").split(/\s+/).filter(Boolean).join(" ").toUpperCase();
}

function dateValue(value: unknown): IsoDate | null {
  if (isBlank(value)) return null;
  try {
    return parseLooseDate(value);
  } catch {
    throw new Error(`date illisible : ${String(value)}`);
  }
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

export function validateFae(
  rows: Row[],
  closingDate: IsoDate,
  referential: VatReferential | undefined,
  config: FaeValidationConfig = {},
): ValidationResult {
  const allowed = new Set((config.allowedRevenueAccounts ?? ALLOWED_FAE_REVENUE_ACCOUNTS).map(accountText));
  const mismatchSeverity = config.vatMismatchSeverity ?? "bloquant";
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
    const client = text(row.Client);
    const referenceRate = vatRateFor(client, referential);
    if (!client) found.push(problem(line, "V1_CLIENT_MISSING", "bloquant", "client obligatoire"));
    else if (referenceRate === null && isBlank(row["TVA %"])) {
      // Avec un taux saisi (ex. repris du grand livre), le client absent du référentiel ne gêne plus.
      found.push(
        problem(
          line,
          "V2_CLIENT_UNKNOWN",
          "avertissement",
          "client absent de Fact_Revenue — renseignez explicitement son taux de TVA",
        ),
      );
    }

    let amount: Dec | null = null;
    let invalidAmount = false;
    try {
      amount = toDec(row["Montant HT"]);
    } catch {
      invalidAmount = true;
      found.push(problem(line, "V3_AMOUNT_INVALID", "bloquant", "montant HT invalide"));
    }
    if (amount === null && !invalidAmount) {
      found.push(problem(line, "V3_AMOUNT_INVALID", "bloquant", "montant HT invalide"));
    } else if (amount !== null) {
      if (amount.lt(0) && !config.allowNegativeAmounts) {
        found.push(problem(line, "V4_AMOUNT_NEGATIVE", "bloquant", "montant HT négatif interdit"));
      } else if (amount.isZero()) {
        found.push(problem(line, "V4_AMOUNT_ZERO", "avertissement", "montant HT égal à zéro"));
      }
    }

    // L'axe analytique est facultatif.
    const account = accountText(row["N° compte"]);
    if (!allowed.has(account)) {
      found.push(problem(line, "V6_ACCOUNT_INVALID", "bloquant", "numéro de compte non autorisé"));
    }

    let enteredRate: Dec | null = null;
    try {
      enteredRate = faeRate(row["TVA %"]);
    } catch {
      found.push(problem(line, "V7_VAT_INVALID", "bloquant", "taux de TVA invalide"));
    }
    if (enteredRate === null && referenceRate === null) {
      found.push(
        problem(line, "V7_VAT_MISSING", "bloquant", "taux de TVA absent : complément manuel obligatoire"),
      );
    }
    if (enteredRate !== null && referenceRate !== null && !enteredRate.eq(referenceRate)) {
      found.push(
        problem(
          line,
          "V7_VAT_MISMATCH",
          mismatchSeverity,
          mismatchSeverity === "bloquant"
            ? "taux de TVA différent du référentiel client"
            : `taux de TVA forcé différent du taux Fact_Revenue du client (${referenceRate.times(100).toFixed()} %)`,
          mismatchSeverity === "bloquant" ? undefined : { rate: referenceRate.times(100).toFixed() },
        ),
      );
    }

    let invoiceStatus: string;
    try {
      invoiceStatus = faeEligibility(row, closingDate);
    } catch (error) {
      invoiceStatus = "invalide";
      found.push(problem(line, "V8_DATE_INVALID", "bloquant", (error as Error).message));
    }
    if (invoiceStatus === "exclue") {
      found.push(
        problem(
          line,
          "V8_INVOICE_AFTER_CUTOFF",
          "avertissement",
          "date de facturation anticipée antérieure ou égale à la clôture — ligne exclue de la FAE",
        ),
      );
    } else if (invoiceStatus === "eligible_sans_date") {
      found.push(
        problem(
          line,
          "V8_INVOICE_DATE_MISSING",
          "avertissement",
          "date de facturation anticipée non renseignée — ligne incluse avec avertissement",
        ),
      );
    }

    let start: IsoDate | null = null;
    let end: IsoDate | null = null;
    try {
      start = dateValue(row["Date début"]);
      end = dateValue(row["Date fin"]);
    } catch (error) {
      start = null;
      end = null;
      found.push(problem(line, "V9_V10_PERIOD_INVALID", "bloquant", (error as Error).message));
    }
    if (start !== null && start > closingDate) {
      found.push(problem(line, "V9_START_AFTER_CUTOFF", "bloquant", "date début postérieure à la clôture"));
    }
    if (start !== null && end !== null && start > end) {
      found.push(problem(line, "V10_PERIOD_REVERSED", "bloquant", "date début postérieure à la date fin"));
    }
    if (start === null || end === null) {
      found.push(problem(line, "V11_PERIOD_MISSING", "avertissement", "dates début/fin non renseignées"));
    }

    const duplicateKey = JSON.stringify([
      normalizeClient(client),
      text(row["Libellé facture"]),
      amount === null ? null : amount.toString(),
      text(row["Code analytique"]),
      account,
      start,
      end,
    ]);
    if (duplicates.has(duplicateKey)) {
      found.push(problem(line, "V12_DUPLICATE", "bloquant", "doublon exact de ligne FAE"));
    } else {
      duplicates.set(duplicateKey, line);
    }

    let status: RowStatus;
    if (found.some((item) => item.severity === "bloquant")) status = "invalide";
    else if (invoiceStatus === "exclue") status = "exclue";
    else if (found.length) status = "valide_avertissement";
    else status = "valide";
    problems.push(...found);
    statuses.push(status);
  });

  return { problems, statuses, hasBlocking: problems.some((item) => item.severity === "bloquant") };
}
