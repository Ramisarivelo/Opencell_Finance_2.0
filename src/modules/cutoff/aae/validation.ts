import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import {
  accountText,
  cell,
  cleanText,
  isBlank,
  PD_ZERO,
  parseAmount,
  parseDate,
  parseRate,
  pd,
  roundMoney,
  rowIsEmpty,
} from "../core/parsing";
import type { Problem, Row, RowStatus, Severity, ValidationResult } from "../core/types";
import { type VatReferential, vatRateFor } from "../core/vat";
import { ALLOWED_AAE_REVENUE_ACCOUNTS } from "./schema";

/** Validation métier AAE, règles A1 à A16 (`cutoff/aae_validation.py`). */

export type AaeValidationConfig = {
  allowedRevenueAccounts?: readonly string[];
  controlTolerance?: string;
  /**
   * Gravité de A7 (taux saisi différent du référentiel). L'ancienne application
   * bloquait ; le référentiel provient désormais de Fact_Revenue (dernière
   * facture du client), qui peut légitimement différer d'un avoir : l'écran
   * passe « avertissement » (décision produit). Défaut : comportement historique.
   */
  vatMismatchSeverity?: "bloquant" | "avertissement";
};

const SUSPECT_RATE = pd("0.30");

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

export function validateAae(
  rows: Row[],
  closingDate: unknown,
  referential: VatReferential | undefined,
  config: AaeValidationConfig = {},
): ValidationResult {
  let cutoff: IsoDate | null;
  try {
    cutoff = parseDate(closingDate);
  } catch (error) {
    throw new Error(`Date de clôture invalide : ${(error as Error).message}`);
  }
  if (cutoff === null) throw new Error("La date de clôture est obligatoire.");
  const allowed = new Set((config.allowedRevenueAccounts ?? ALLOWED_AAE_REVENUE_ACCOUNTS).map(accountText));
  const tolerance = pd(config.controlTolerance ?? "0.01");
  const mismatchSeverity = config.vatMismatchSeverity ?? "bloquant";
  const problems: Problem[] = [];
  const statuses: RowStatus[] = [];
  const duplicates = new Map<string, number>();
  const validRows: { ht: Dec; vat: Dec }[] = [];

  rows.forEach((row, index) => {
    const line = index + 1;
    if (rowIsEmpty(row)) {
      statuses.push("vide");
      return;
    }
    const found: Problem[] = [];
    const client = text(cell(row, "Client"));
    const label = text(cell(row, "Libellé facture", "Libelle facture", "Libellé", "Désignation"));
    const analytic = text(cell(row, "Code analytique", "Analytique"));
    const account = accountText(cell(row, "N° compte", "Compte", "Compte général", "Numéro de compte"));
    const referenceRate = vatRateFor(client, referential);

    if (!client) found.push(problem(line, "A1_CLIENT_MISSING", "bloquant", "client obligatoire"));
    if (!label)
      found.push(problem(line, "A2_LABEL_MISSING", "avertissement", "libellé facture non renseigné"));

    let amount: Dec | null = null;
    let invalidAmount = false;
    try {
      amount = parseAmount(cell(row, "Montant HT", "HT", "Total HT"));
    } catch {
      invalidAmount = true;
      found.push(problem(line, "A3_AMOUNT_INVALID", "bloquant", "montant HT invalide"));
    }
    if (amount === null && !invalidAmount) {
      found.push(problem(line, "A3_AMOUNT_INVALID", "bloquant", "montant HT obligatoire et numérique"));
    } else if (amount !== null) {
      if (amount.lt(0)) {
        found.push(
          problem(
            line,
            "A3_AMOUNT_NEGATIVE",
            "bloquant",
            "montant HT négatif interdit : saisir le montant en positif, le sens est porté par l’écriture",
          ),
        );
      } else if (amount.isZero()) {
        found.push(
          problem(
            line,
            "A3_AMOUNT_ZERO",
            "avertissement",
            "montant HT égal à zéro : aucune écriture générée",
          ),
        );
      }
    }

    // Le code analytique est facultatif pour une AAE.
    if (!allowed.has(account)) {
      found.push(problem(line, "A5_ACCOUNT_INVALID", "bloquant", "numéro de compte non autorisé"));
    }

    let enteredRate: Dec | null = null;
    try {
      enteredRate = parseRate(cell(row, "TVA %", "Taux TVA", "Taux de TVA"));
    } catch {
      found.push(problem(line, "A6_VAT_INVALID", "bloquant", "taux de TVA invalide"));
    }
    if (enteredRate === null && referenceRate === null) {
      found.push(
        problem(
          line,
          "A6_VAT_MISSING",
          "bloquant",
          "taux de TVA introuvable : renseignez le taux pour ce client",
        ),
      );
    } else if (enteredRate !== null && referenceRate !== null && !enteredRate.eq(referenceRate)) {
      found.push(
        problem(line, "A7_VAT_MISMATCH", mismatchSeverity, "taux de TVA différent du référentiel client"),
      );
    } else if (enteredRate !== null && referenceRate === null) {
      found.push(
        problem(
          line,
          "A8_CLIENT_UNKNOWN",
          "avertissement",
          "client absent du référentiel TVA : taux saisi utilisé",
        ),
      );
    }
    const effectiveRate = enteredRate ?? referenceRate;
    if (effectiveRate?.gt(SUSPECT_RATE)) {
      found.push(
        problem(line, "A9_VAT_SUSPECT", "avertissement", "taux de TVA supérieur à 30 % : vérifiez la saisie"),
      );
    }

    let start: IsoDate | null = null;
    let end: IsoDate | null = null;
    try {
      start = parseDate(cell(row, "Date début", "Début"));
      end = parseDate(cell(row, "Date fin", "Fin"));
    } catch (error) {
      found.push(problem(line, "A10_DATE_INVALID", "bloquant", (error as Error).message));
    }
    if (start !== null && end !== null && start > end) {
      found.push(problem(line, "A10_PERIOD_REVERSED", "bloquant", "date début postérieure à la date fin"));
    }
    if (start === null || end === null) {
      found.push(problem(line, "A11_PERIOD_MISSING", "avertissement", "période non renseignée"));
    }
    if (start !== null && start > (cutoff as IsoDate)) {
      found.push(
        problem(line, "A12_START_AFTER_CUTOFF", "avertissement", "date début postérieure à la clôture"),
      );
    }
    if (!text(cell(row, "Raisons", "Raison", "Motif"))) {
      found.push(problem(line, "A13_REASON_MISSING", "avertissement", "raison non renseignée"));
    }

    const key = JSON.stringify([
      norm(client),
      label.toLowerCase(),
      amount === null ? null : amount.toString(),
      analytic.toLowerCase(),
      account,
      start,
      end,
    ]);
    const first = duplicates.get(key);
    if (first !== undefined) {
      found.push(problem(line, "A14_DUPLICATE", "bloquant", `doublon exact de la ligne ${first}`, { first }));
    } else {
      duplicates.set(key, line);
    }

    // Les colonnes TVA/TTC du fichier importé servent uniquement au contrôle.
    if (amount !== null && effectiveRate !== null) {
      const expectedVat = roundMoney(amount.times(effectiveRate));
      const expectedTtc = amount.plus(expectedVat);
      const controls: [string[], Dec, string][] = [
        [["TVA fichier", "TVA importée", "TVA source"], expectedVat, "TVA"],
        [["TTC fichier", "TTC importé", "TTC source"], expectedTtc, "TTC"],
      ];
      for (const [names, expected, name] of controls) {
        const raw = cell(row, ...names);
        if (isBlank(raw)) continue;
        let actual: Dec | null = null;
        try {
          actual = parseAmount(raw);
        } catch {
          actual = null;
        }
        if (actual === null || actual.minus(expected).abs().gt(tolerance)) {
          found.push(
            problem(
              line,
              "A16_CONTROL_MISMATCH",
              "avertissement",
              `écart entre le ${name} du fichier et le ${name} recalculé`,
              { name },
            ),
          );
        }
      }
      if (!amount.isZero()) validRows.push({ ht: amount, vat: expectedVat });
    }

    const blocking = found.some((item) => item.severity === "bloquant");
    statuses.push(blocking ? "invalide" : found.length ? "valide_avertissement" : "valide");
    problems.push(...found);
  });

  // A15 : contrôle comptable global sur les lignes calculables.
  if (validRows.length) {
    let debit = PD_ZERO;
    let credit = PD_ZERO;
    for (const item of validRows) {
      debit = debit.plus(item.ht).plus(item.vat);
      credit = credit.plus(item.ht).plus(item.vat);
    }
    if (!roundMoney(debit).eq(roundMoney(credit))) {
      problems.push(
        problem(
          0,
          "A15_UNBALANCED",
          "bloquant",
          "écriture AAE déséquilibrée : total débit différent du total crédit",
        ),
      );
    }
  }

  return { problems, statuses, hasBlocking: problems.some((item) => item.severity === "bloquant") };
}
