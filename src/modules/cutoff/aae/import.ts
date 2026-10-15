import type { Dec } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import type { CellRaw, DetectionResult } from "../core/detection";
import type { Reconciliation } from "../core/engine";
import { decText, rawText, sourceLabel, textOrNull } from "../core/import-helpers";
import { cleanText, parseAmount, parseDate, parseRate, pd, roundMoney } from "../core/parsing";
import type { Row } from "../core/types";
import { type VatReferential, vatRateFor } from "../core/vat";
import { applyAae, computeAaeTotals } from "./calc";

/** Import AAE depuis le détecteur générique (`cutoff/aae_import.py`). */

export class AaeImportError extends Error {}

/** TVA/TTC lus dans le fichier : contrôle uniquement, jamais repris dans la grille. */
export type AaeImportControl = { line: number | null; TVA: CellRaw; TTC: CellRaw };

const REQUIRED = ["client", "libelle_facture", "montant_ht"];

export function toAaeRows(
  detection: DetectionResult,
  options: { defaultAccount?: string; confirmType?: boolean; sourceName?: string } = {},
): { rows: Row[]; warnings: string[]; controls: AaeImportControl[] } {
  if (detection.status === "type_incompatible") {
    throw new AaeImportError(detection.alerts.at(-1) ?? "Type de fichier AAE non confirmé.");
  }
  if (detection.status === "type_incertain" && !options.confirmType) {
    throw new AaeImportError("Type de fichier incertain : confirmez qu'il s'agit d'une feuille AAE.");
  }
  const mapping = detection.mapping;
  const missing = REQUIRED.filter((key) => !(key in mapping));
  if (missing.length) throw new AaeImportError(`Colonnes AAE obligatoires absentes : ${missing.join(", ")}.`);
  const defaultAccount = options.defaultAccount ?? "706";
  const warnings: string[] = [];
  const controls: AaeImportControl[] = [];
  const rows = detection.rows.map((item, index) => {
    const line = detection.rowMeta[index]?.sourceRow ?? null;
    let amount: string | null;
    let rate: string | null;
    let start: string | null;
    let end: string | null;
    try {
      amount = decText(parseAmount(item.montant_ht));
      rate = "tva_pct" in mapping ? decText(parseRate(item.tva_pct)) : null;
      start = "date_debut" in mapping ? parseDate(item.date_debut) : null;
      end = "date_fin" in mapping ? parseDate(item.date_fin) : null;
    } catch (error) {
      // Les valeurs invalides restent dans la grille pour que la validation les signale.
      amount = rawText(item.montant_ht);
      rate = rawText(item.tva_pct);
      start = rawText(item.date_debut);
      end = rawText(item.date_fin);
      warnings.push(`Ligne ${line}: conversion à vérifier (${(error as Error).message}).`);
    }
    let account = "n_compte" in mapping ? cleanText(item.n_compte) : "";
    if (!account) {
      account = defaultAccount;
      warnings.push(`Ligne ${line}: compte absent, compte par défaut ${defaultAccount}.`);
    }
    controls.push({ line, TVA: item.tva ?? null, TTC: item.ttc ?? null });
    const row: Row = {
      Client: textOrNull(cleanText(item.client)),
      "Libellé facture": textOrNull(cleanText(item.libelle_facture)),
      "Montant HT": amount,
      "Code analytique": textOrNull(cleanText(item.code_analytique)),
      "TVA %": rate,
      TVA: null,
      TTC: null,
      "N° compte": account,
      "Date début": start,
      "Date fin": end,
      Raisons: textOrNull(cleanText(item.raisons)),
      Actions: textOrNull(cleanText(item.actions)),
      Source: sourceLabel(detection, options.sourceName),
      "Ligne fichier": line === null ? null : String(line),
    };
    return row;
  });
  return { rows, warnings, controls };
}

/** `{:,.2f}` Python : séparateur de milliers « , » et point décimal. */
function fmt(value: Dec): string {
  const [integer, decimals] = value.toFixed(2).split(".");
  const sign = integer.startsWith("-") ? "-" : "";
  const digits = integer.replace("-", "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${digits}.${decimals}`;
}

function amountOrNull(value: unknown): Dec | null {
  try {
    return parseAmount(value);
  } catch {
    return null;
  }
}

/** Compare les totaux et contrôles par ligne du fichier avec les valeurs recalculées. */
export function reconcileAae(
  rows: Row[],
  controls: readonly AaeImportControl[],
  detection: DetectionResult,
  referential: VatReferential | undefined,
  tolerance = "0.01",
): Reconciliation {
  const calculated = applyAae(rows, referential);
  const totals = computeAaeTotals(calculated);
  const fileHt = amountOrNull(detection.totalValues.montant_ht ?? null);
  const fileVat = amountOrNull(detection.totalValues.tva ?? null);
  const fileTtc = amountOrNull(detection.totalValues.ttc ?? null);
  const gap = (file: Dec | null, computed: string) =>
    file === null ? null : roundMoney(file.minus(computed));
  const htGap = gap(fileHt, totals.totalHt);
  const vatGap = gap(fileVat, totals.totalVat);
  const ttcGap = gap(fileTtc, totals.totalTtc);
  const lineTolerance = pd(tolerance);
  // Le total Excel peut conserver des fractions non arrondies : tolérance par ligne.
  const globalTolerance = lineTolerance.times(Math.max(rows.length, 1));
  const alerts: string[] = [];
  if (htGap !== null && !htGap.isZero()) {
    alerts.push(`Total HT du fichier différent de la somme des lignes (écart ${fmt(htGap.abs())}).`);
  }
  if (vatGap?.abs().gt(globalTolerance)) {
    alerts.push(`Total TVA du fichier différent de la TVA recalculée (écart ${fmt(vatGap.abs())}).`);
  }
  if (ttcGap?.abs().gt(globalTolerance)) {
    alerts.push(`Total TTC du fichier différent du TTC recalculé (écart ${fmt(ttcGap.abs())}).`);
  }
  const lineAlerts: string[] = [];
  controls.forEach((control, position) => {
    if (position >= calculated.length) return;
    for (const name of ["TVA", "TTC"] as const) {
      const raw = control[name];
      if (raw === null || raw === undefined || String(raw).trim() === "") continue;
      const actual = amountOrNull(raw);
      const expected = amountOrNull(calculated[position][name]);
      if (expected === null || actual === null || actual.minus(expected).abs().gt(lineTolerance)) {
        lineAlerts.push(`Ligne ${control.line}: ${name} du fichier différent du montant recalculé.`);
      }
    }
  });
  alerts.push(...lineAlerts);
  const unknownClients = [
    ...new Set(
      rows.filter((row) => vatRateFor(row.Client, referential) === null).map((row) => norm(row.Client)),
    ),
  ].sort();
  const text = (value: Dec | null) => (value === null ? null : value.toFixed(2));
  return {
    coherent:
      (htGap === null || htGap.isZero()) &&
      (vatGap === null || vatGap.abs().lte(globalTolerance)) &&
      (ttcGap === null || ttcGap.abs().lte(globalTolerance)) &&
      lineAlerts.length === 0,
    alerts,
    details: {
      "Total HT fichier": text(fileHt),
      "Total HT lignes": totals.totalHt,
      "Écart HT": text(htGap),
      "Total TVA fichier": text(fileVat),
      "Total TVA recalculée": totals.totalVat,
      "Écart TVA": text(vatGap),
      "Total TTC fichier": text(fileTtc),
      "Total TTC recalculé": totals.totalTtc,
      "Écart TTC": text(ttcGap),
      "Clients absents du référentiel": unknownClients.length ? unknownClients.join(", ") : null,
    },
  };
}
