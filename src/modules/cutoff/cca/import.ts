import type { Dec } from "@/lib/core/money";
import type { CellRaw, DetectionResult } from "../core/detection";
import type { Reconciliation } from "../core/engine";
import { decText, rawText, sourceLabel, textOrNull } from "../core/import-helpers";
import { cleanText, parseAmount, parseDate, parseInvoiceDate, roundMoney } from "../core/parsing";
import type { Row } from "../core/types";
import { applyCca, computeCcaTotals } from "./calc";

/** Import CCA depuis le détecteur générique (`cutoff/cca_import.py`). */

export class CcaImportError extends Error {}

const REQUIRED = ["fournisseur", "date_debut", "date_fin", "n_compte", "montant_ht"];

/** Valeurs de contrôle du fichier (jamais reprises dans la grille). */
export type CcaImportControl = { line: number | null; cca: CellRaw; prorata: CellRaw };

export type CcaImport = { rows: Row[]; warnings: string[]; controls: CcaImportControl[] };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function toCcaRows(
  detection: DetectionResult,
  options: { confirmType?: boolean; sourceName?: string } = {},
): CcaImport {
  if (detection.status === "type_incompatible") {
    throw new CcaImportError(detection.alerts.at(-1) ?? "Type de fichier CCA incompatible.");
  }
  if (detection.status === "type_incertain" && !options.confirmType) {
    throw new CcaImportError("Type de fichier incertain : confirmez qu'il s'agit d'une feuille CCA.");
  }
  const mapping = detection.mapping;
  const missing = REQUIRED.filter((key) => !(key in mapping));
  if (missing.length) throw new CcaImportError(`Colonnes CCA obligatoires absentes : ${missing.join(", ")}.`);
  const warnings: string[] = [];
  const controls: CcaImportControl[] = [];
  const rows = detection.rows.map((item, index) => {
    const line = detection.rowMeta[index]?.sourceRow ?? null;
    const rawInvoice = "date_facture" in mapping ? (item.date_facture ?? null) : null;
    const invoice = parseInvoiceDate(rawInvoice);
    let invoiceValue: string | null;
    if (invoice.kind === "date") invoiceValue = invoice.date;
    else if (invoice.kind === "fnp") invoiceValue = "FNP";
    else if (invoice.kind === "vide") invoiceValue = null;
    else {
      invoiceValue = rawText(rawInvoice);
      warnings.push(`Ligne ${line}: date facture à vérifier.`);
    }
    let amount: string | null;
    try {
      amount = decText(parseAmount(item.montant_ht));
    } catch (error) {
      amount = rawText(item.montant_ht);
      warnings.push(`Ligne ${line}: montant HT à vérifier (${errorMessage(error)}).`);
    }
    let start: string | null;
    try {
      start = parseDate(item.date_debut);
    } catch {
      start = rawText(item.date_debut);
      warnings.push(`Ligne ${line}: date début à vérifier.`);
    }
    let end: string | null;
    try {
      end = parseDate(item.date_fin);
    } catch {
      end = rawText(item.date_fin);
      warnings.push(`Ligne ${line}: date fin à vérifier.`);
    }
    controls.push({
      line,
      cca: "cca" in mapping ? (item.cca ?? null) : null,
      prorata: "prorata" in mapping ? (item.prorata ?? null) : null,
    });
    const row: Row = {
      "Date facture": invoiceValue,
      Fournisseur: textOrNull(cleanText(item.fournisseur)),
      "Date début": start,
      "Date fin": end,
      "N° compte": textOrNull(cleanText(item.n_compte)),
      "Montant HT": amount,
      Analytique: textOrNull(cleanText(item.code_analytique)),
      "CCA forcé": null,
      Note: "note" in mapping ? textOrNull(cleanText(item.note)) : null,
      Source: sourceLabel(detection, options.sourceName),
      "Ligne fichier": line === null ? null : String(line),
    };
    return row;
  });
  return { rows, warnings, controls };
}

/** Format Python `{:,.2f}` (séparateur de milliers « , »). */
function fmt(value: Dec): string {
  const [integer, decimals] = value.toFixed(2).split(".");
  return `${integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${decimals}`;
}

function amountOrNull(value: CellRaw | undefined): Dec | null {
  try {
    return parseAmount(value ?? null);
  } catch {
    return null;
  }
}

/**
 * Rapproche le CCA du fichier (ligne TOTAL, colonnes de contrôle) avec les
 * calculs de l'application. Sans `controls`, ils sont relus de la détection.
 */
export function reconcileCca(
  rows: Row[],
  detection: DetectionResult,
  closingDate: string,
  imported: { controls?: CcaImportControl[]; warnings?: string[] } = {},
): Reconciliation {
  let controls = imported.controls;
  let warnings = imported.warnings;
  if (controls === undefined || warnings === undefined) {
    try {
      const fresh = toCcaRows(detection, { confirmType: true });
      controls ??= fresh.controls;
      warnings ??= fresh.warnings;
    } catch {
      controls ??= [];
      warnings ??= [];
    }
  }
  const calculated = applyCca(rows, closingDate);
  const totals = computeCcaTotals(calculated);
  const totalCca = roundMoney(totals.totalCca);
  const fileCca = amountOrNull(detection.totalValues.cca);
  const gap = fileCca === null ? null : roundMoney(fileCca.minus(totalCca));
  const alerts: string[] = [];
  if (gap !== null && !gap.isZero()) {
    alerts.push(
      `Total CCA du fichier ${fmt(fileCca as Dec)} différent du CCA recalculé ${fmt(totalCca)} (écart ${fmt(gap.abs())}).`,
    );
  }
  const lineAlerts: string[] = [];
  controls.forEach((control, position) => {
    if (position >= calculated.length) return;
    const expected = amountOrNull(calculated[position].CCA);
    if (expected !== null && control.cca !== null && control.cca !== "") {
      const actual = amountOrNull(control.cca);
      if (actual === null || actual.minus(expected).abs().gt("0.01")) {
        lineAlerts.push(`Ligne ${control.line}: CCA du fichier différent du CCA recalculé.`);
      }
    }
    const expectedRatio = amountOrNull(calculated[position].Prorata);
    if (expectedRatio !== null && control.prorata !== null && control.prorata !== "") {
      const actual = amountOrNull(control.prorata);
      if (actual === null || actual.minus(expectedRatio).abs().gt("0.0001")) {
        lineAlerts.push(`Ligne ${control.line}: prorata du fichier différent du prorata recalculé.`);
      }
    }
  });
  alerts.push(...lineAlerts);
  for (const item of detection.hardcodedCells) {
    if (item.field === "cca") {
      alerts.push(`Ligne ${item.line}: valeur CCA saisie en dur dans une colonne de contrôle.`);
    }
  }
  alerts.push(...warnings);
  return {
    coherent: (gap === null || gap.isZero()) && lineAlerts.length === 0,
    alerts,
    details: {
      "CCA fichier": fileCca === null ? null : fileCca.toFixed(2),
      "CCA recalculé": totals.totalCca,
      "Écart CCA": gap === null ? null : gap.toFixed(2),
    },
  };
}
