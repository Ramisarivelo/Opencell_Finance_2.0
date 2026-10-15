import { accountText, isBlank, rowIsEmpty, toDec } from "../core/parsing";
import type { Problem, Row, RowStatus, ValidationResult } from "../core/types";
import { computeFnpRow } from "./calc";
import { FNP_ACCOUNT_PATTERN, FNP_COMMON_VAT_RATES } from "./schema";

export function validateFnp(rows: Row[], closingDate: string): ValidationResult {
  const problems: Problem[] = [];
  const statuses: RowStatus[] = [];
  const seen = new Map<string, number>();
  const descriptions = new Map<string, Set<string>>();
  rows.forEach((row, index) => {
    if (rowIsEmpty(row)) {
      statuses.push("vide");
      return;
    }
    const start = problems.length;
    const add = (code: string, message: string, severity: Problem["severity"] = "bloquant") =>
      problems.push({ line: index + 1, code, message, severity });
    const c = computeFnpRow(row, closingDate);
    const description = row.Description?.trim() ?? "";
    if (!description) add("N1_DESCRIPTION_MISSING", "Description obligatoire.");
    if (c.erreurCalcul) add("N8_CALCULATION_INVALID", c.erreurCalcul);
    let ht = c.ht;
    try {
      ht ??= toDec(row["Montant HT"]);
    } catch {
      add("N2_AMOUNT_INVALID", "Montant HT invalide.");
    }
    if (ht === null) add("N2_AMOUNT_MISSING", "Montant HT obligatoire.");
    else if (ht.lt(0)) add("N2_AMOUNT_NEGATIVE", "Montant HT négatif interdit.");
    const account = accountText(row["N° compte"]);
    if (!new RegExp(FNP_ACCOUNT_PATTERN).test(account) || account === "601")
      add(
        "N3_ACCOUNT_INVALID",
        "Compte de charge de classe 6 attendu.",
        ht && !ht.isZero() ? "bloquant" : "avertissement",
      );
    const analytic = row["Code analytique"]?.trim();
    if (analytic && !/^[A-Za-z0-9-]{3,10}$/.test(analytic))
      add("N4_ANALYTIC_INVALID", "Code analytique : 3 à 10 caractères alphanumériques ou tirets.");
    let rate = null;
    try {
      rate = toDec(row["Taux TVA (%)"]);
    } catch {
      add("N5_VAT_INVALID", "Taux TVA invalide.");
    }
    if (rate === null)
      add("N5_VAT_MISSING", "Taux TVA obligatoire.", ht && !ht.isZero() ? "bloquant" : "avertissement");
    else if (rate.lt(0) || rate.gt(100)) add("N5_VAT_INVALID", "Taux TVA hors de 0 à 100 %.");
    else if (!FNP_COMMON_VAT_RATES.some((r) => rate?.eq(r)))
      add("N5_VAT_UNUSUAL", "Taux TVA inhabituel.", "avertissement");
    if (!isBlank(row["TVA forcée"]))
      try {
        const forced = toDec(row["TVA forcée"]);
        if (forced && ht && (forced.lt(0) || forced.gt(ht)))
          add("N7_FORCED_VAT_RANGE", "TVA forcée hors de l'intervalle 0 à HT.");
        else if (!row.Note?.trim()) add("N7_FORCED_VAT_NOTE_MISSING", "Justifiez la TVA forcée dans Note.");
        else add("N7_FORCED_VAT_APPLIED", "TVA forcée appliquée.", "avertissement");
      } catch {
        add("N7_FORCED_VAT_INVALID", "TVA forcée invalide.");
      }
    if (ht && !ht.isZero()) {
      const key = JSON.stringify([
        description.toLowerCase(),
        account,
        analytic?.toLowerCase(),
        ht.toString(),
        rate?.toString(),
      ]);
      if (seen.has(key)) add("N9_DUPLICATE", `Doublon de la ligne ${seen.get(key)}.`);
      else seen.set(key, index + 1);
      const amounts = descriptions.get(description.toLowerCase()) ?? new Set<string>();
      amounts.add(ht.toString());
      descriptions.set(description.toLowerCase(), amounts);
    }
    for (const [field, expected] of [
      ["Montant HT", c.ht],
      ["TVA", c.tva],
      ["TTC", c.ttc],
    ] as const) {
      const raw = row[`${field} fichier`] ?? row[`${field} import`] ?? row[`${field} source`];
      if (!isBlank(raw) && expected)
        try {
          const actual = toDec(raw);
          if (!actual || actual.minus(expected).abs().gt("0.01"))
            add("N12_CONTROL_MISMATCH", `Écart ${field} avec le fichier.`, "avertissement");
        } catch {
          add("N12_CONTROL_MISMATCH", `${field} source illisible.`, "avertissement");
        }
    }
    const local = problems.slice(start);
    statuses.push(
      local.some((p) => p.severity === "bloquant")
        ? "invalide"
        : ht?.isZero()
          ? "sans_fnp"
          : local.some((p) => p.severity === "avertissement")
            ? "valide_avertissement"
            : "valide",
    );
  });
  rows.forEach((row, i) => {
    if ((descriptions.get(row.Description?.trim().toLowerCase() ?? "")?.size ?? 0) > 1) {
      problems.push({
        line: i + 1,
        code: "N10_DESCRIPTION_AMOUNTS",
        message: "Même description avec des montants différents.",
        severity: "avertissement",
      });
      if (statuses[i] === "valide") statuses[i] = "valide_avertissement";
    }
  });
  return { problems, statuses, hasBlocking: problems.some((p) => p.severity === "bloquant") };
}
