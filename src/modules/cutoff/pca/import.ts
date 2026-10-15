import type { Dec } from "@/lib/core/money";
import type { DetectionResult } from "../core/detection";
import type { Reconciliation } from "../core/engine";
import { decText, rawText, sourceLabel, textOrNull } from "../core/import-helpers";
import { cleanText, parseAmount, parseDate, pd, roundMoney } from "../core/parsing";
import type { Row } from "../core/types";
import { applyPca, computePcaTotals } from "./calc";

/** Import PCA depuis le détecteur générique (`cutoff/pca_import.py`). */

export class PcaImportError extends Error {}

const REQUIRED = ["client", "montant_ht", "date_debut", "date_fin"];

export function toPcaRows(
  detection: DetectionResult,
  options: { defaultAccount?: string; sourceName?: string } = {},
): { rows: Row[]; warnings: string[] } {
  const mapping = detection.mapping;
  const missing = REQUIRED.filter((key) => !(key in mapping));
  if (missing.length) throw new PcaImportError(`Colonnes PCA obligatoires absentes : ${missing.join(", ")}.`);
  const defaultAccount = options.defaultAccount ?? "706";
  const warnings: string[] = [];
  const rows = detection.rows.map((item, index) => {
    const line = detection.rowMeta[index]?.sourceRow ?? null;
    const client = cleanText(item.client);
    const invoice = cleanText(item.n_facture);
    const analytic = cleanText(item.code_analytique);
    let account = "compte" in mapping ? cleanText(item.compte) : "";
    let amount: string | null;
    let start: string | null;
    let end: string | null;
    try {
      amount = decText(parseAmount(item.montant_ht));
      start = parseDate(item.date_debut);
      end = parseDate(item.date_fin);
    } catch (error) {
      // Les valeurs invalides restent dans la grille pour que la validation les signale.
      amount = rawText(item.montant_ht);
      start = rawText(item.date_debut);
      end = rawText(item.date_fin);
      warnings.push(`Ligne ${line}: conversion à vérifier (${(error as Error).message}).`);
    }
    if (!account) {
      account = defaultAccount;
      warnings.push(`Ligne ${line}: compte absent, compte par défaut ${defaultAccount}.`);
    }
    const row: Row = {
      Client: textOrNull(client),
      "N° facture": textOrNull(invoice),
      "Montant HT": amount,
      "Code analytique": textOrNull(analytic),
      "Date début": start,
      "Date fin": end,
      Compte: account,
      Source: sourceLabel(detection, options.sourceName),
      "Ligne fichier": line === null ? null : String(line),
    };
    return row;
  });
  return { rows, warnings };
}

function fmt(value: Dec): string {
  return value.toFixed(2);
}

/** Rapproche les totaux du fichier (ligne TOTAL) avec les valeurs recalculées. */
export function reconcilePca(rows: Row[], detection: DetectionResult, closingDate: string): Reconciliation {
  const totals = computePcaTotals(applyPca(rows, closingDate));
  const readTotal = (key: string): Dec | null => {
    try {
      return parseAmount(detection.totalValues[key] ?? null);
    } catch {
      return null;
    }
  };
  const fileHt = readTotal("montant_ht");
  const filePca = readTotal("pca_bilan");
  const alerts: string[] = [];
  const htGap = fileHt === null ? null : roundMoney(fileHt.minus(totals.totalHt));
  const pcaGap = filePca === null ? null : roundMoney(filePca.minus(totals.totalPca));
  if (htGap !== null && !htGap.isZero()) {
    alerts.push(
      `Total HT du fichier ${fmt(fileHt as Dec)} différent de la somme des lignes ${totals.totalHt} (écart ${fmt(htGap.abs())}).`,
    );
  }
  // Le total Excel peut conserver les fractions non arrondies : tolérance de 0,01 € par ligne.
  const tolerance = pd("0.01").times(Math.max(rows.length, 1));
  if (pcaGap?.abs().gt(tolerance)) {
    alerts.push(`PCA du fichier différent du PCA recalculé (écart ${fmt(pcaGap.abs())}).`);
  }
  const pcaCoherent = pcaGap === null || pcaGap.abs().lte(tolerance);
  return {
    coherent: (htGap === null || htGap.isZero()) && pcaCoherent,
    alerts,
    details: {
      "Total HT fichier": fileHt === null ? null : fmt(fileHt),
      "Total HT lignes": totals.totalHt,
      "Écart HT": htGap === null ? null : fmt(htGap),
      "PCA fichier": filePca === null ? null : fmt(filePca),
      "PCA recalculé": totals.totalPca,
      "Écart PCA": pcaGap === null ? null : fmt(pcaGap),
    },
  };
}
