import { parseAmount } from "@/modules/cutoff/core/parsing";
import { parsePcaLine } from "./period-parser";
import { type JsonObject, pyStr, truthy } from "./py";

/** Filtre d'éligibilité PCA des lignes de factures clients (port de `pca_filter.py`). */

export const RETAINED_PERIODICITIES: ReadonlySet<string> = new Set(["quarterly", "semiannual", "annual"]);
export const CUSTOM_PERIODICITY = "custom";
/** Comptes de produits autorisés (`cutoff.schema.ALLOWED_PCA_REVENUE_ACCOUNTS`). */
export const ALLOWED_PCA_REVENUE_ACCOUNTS: readonly string[] = ["706", "7069"];

export type PcaFilterResult = {
  allRows: JsonObject[];
  eligibleRows: JsonObject[];
  excludedRows: JsonObject[];
  quarantineRows: JsonObject[];
  counts: { input: number; eligible: number; excluded_monthly: number; quarantine: number };
};

function textOf(value: unknown): string {
  return (truthy(value) ? pyStr(value) : "").trim();
}

/** Champs bloquants de publication, contrôlés avant l'éligibilité. */
function incompleteReason(row: JsonObject): string {
  if (!textOf(row.Client)) return "client absent";
  let amount: unknown;
  try {
    amount = parseAmount(row["Montant HT"]);
  } catch {
    return "montant HT invalide";
  }
  if (amount === null) return "montant HT absent";
  if (!ALLOWED_PCA_REVENUE_ACCOUNTS.includes(textOf(row.Compte))) return "compte de produit non autorisé";
  return "";
}

/**
 * Classe chaque ligne une seule fois en conservant sa provenance brute. Toute
 * période non mensuelle explicite est éligible, y compris une durée non
 * calendaire (`custom`) ; la quarantaine reste réservée aux périodes absentes
 * ou ambiguës et aux lignes non publiables.
 */
export function applyPcaFilter(rows: Iterable<JsonObject>): PcaFilterResult {
  const allRows: JsonObject[] = [];
  const eligibleRows: JsonObject[] = [];
  const excludedRows: JsonObject[] = [];
  const quarantineRows: JsonObject[] = [];
  for (const row of rows) {
    const parsed = parsePcaLine(row);
    const periodicity = parsed.PCA_Periodicity;
    const reason = parsed.PCA_Period_Reason || "";
    let enriched: JsonObject;
    if (parsed.PCA_Period_Status !== "recognized") {
      enriched = {
        ...parsed,
        PCA_Eligibility: "quarantine",
        PCA_Eligibility_Reason: `période absente ou ambiguë${reason ? ` (${reason})` : ""}`,
      };
      quarantineRows.push(enriched);
    } else if (periodicity === "monthly") {
      enriched = {
        ...parsed,
        PCA_Eligibility: "excluded",
        PCA_Eligibility_Reason: "facturation mensuelle exclue du PCA",
      };
      excludedRows.push(enriched);
    } else if (
      periodicity !== null &&
      (RETAINED_PERIODICITIES.has(periodicity) || periodicity === CUSTOM_PERIODICITY)
    ) {
      const incomplete = incompleteReason(parsed);
      if (incomplete) {
        enriched = {
          ...parsed,
          PCA_Eligibility: "quarantine",
          PCA_Eligibility_Reason: `${incomplete} : ligne non publiable`,
        };
        quarantineRows.push(enriched);
      } else {
        enriched = {
          ...parsed,
          PCA_Eligibility: "eligible",
          PCA_Eligibility_Reason:
            periodicity === CUSTOM_PERIODICITY
              ? "durée explicite non mensuelle retenue à contrôle"
              : "périodicité non mensuelle retenue",
        };
        eligibleRows.push(enriched);
      }
    } else {
      enriched = {
        ...parsed,
        PCA_Eligibility: "quarantine",
        PCA_Eligibility_Reason: "périodicité non reconnue",
      };
      quarantineRows.push(enriched);
    }
    allRows.push(enriched);
  }
  return {
    allRows,
    eligibleRows,
    excludedRows,
    quarantineRows,
    counts: {
      input: allRows.length,
      eligible: eligibleRows.length,
      excluded_monthly: excludedRows.length,
      quarantine: quarantineRows.length,
    },
  };
}
