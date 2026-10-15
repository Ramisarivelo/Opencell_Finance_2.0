import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import type { Dec } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { pd, toDec } from "./parsing";
import { parseCsv, sniffDelimiter } from "./workbook-reader";

/**
 * Référentiel de TVA client du cut-off.
 *
 * L'ancien fichier `clients_vat.csv` est remplacé par l'instantané
 * Fact_Revenue : pour chaque End customer / Billable customer, le taux de la
 * facture la plus récente (date de facture, puis numéro de facture). La clé
 * de rapprochement est `norm()` (minuscules, sans accents ni ponctuation).
 */

export type VatEntry = {
  /** Ratio exact (« 0.2 »). */
  rate: string;
  /** Nom tel qu'il figure dans la source. */
  name: string;
  invoiceDate: string | null;
  invoiceId: string | null;
};

export type VatReferential = Record<string, VatEntry>;

/** Normalise un taux Fact_Revenue (0.2 ou 20) en ratio ; `null` si illisible ou hors 0–100 %. */
export function ratioFromRate(value: unknown): Dec | null {
  let rate: Dec | null;
  try {
    rate = toDec(value);
  } catch {
    return null;
  }
  if (rate === null) return null;
  const ratio = rate.gt(1) ? rate.div(100) : rate;
  if (ratio.lt(0) || ratio.gt(1)) return null;
  return ratio;
}

function newer(candidate: FactRevenueLine, current: VatEntry): boolean {
  const a = candidate.invoiceDate ?? "";
  const b = current.invoiceDate ?? "";
  if (a !== b) return a > b;
  return (candidate.invoiceId ?? "") > (current.invoiceId ?? "");
}

/** Taux le plus récent par client (End customer puis Billable customer). */
export function buildVatReferential(lines: FactRevenueLine[]): VatReferential {
  const byEnd: VatReferential = {};
  const byBillable: VatReferential = {};
  for (const line of lines) {
    const ratio = ratioFromRate(line.vatRate);
    if (ratio === null) continue;
    for (const [target, name] of [
      [byEnd, line.endCustomer],
      [byBillable, line.billableCustomer],
    ] as const) {
      const key = norm(name);
      if (!key) continue;
      const current = target[key];
      if (!current || newer(line, current)) {
        target[key] = {
          rate: ratio.toFixed(),
          name: String(name),
          invoiceDate: line.invoiceDate,
          invoiceId: line.invoiceId,
        };
      }
    }
  }
  // Le client final prime sur le client facturé lorsque les deux existent.
  return { ...byBillable, ...byEnd };
}

/** Taux du référentiel pour un client, `null` s'il est inconnu. */
export function vatRateFor(client: unknown, referential: VatReferential | undefined): Dec | null {
  if (!referential) return null;
  const entry = referential[norm(client)];
  return entry ? pd(entry.rate) : null;
}

export function vatEntryFor(client: unknown, referential: VatReferential | undefined): VatEntry | null {
  if (!referential) return null;
  return referential[norm(client)] ?? null;
}

/**
 * Lecture du format historique `client;soumis_tva;taux` (tests de parité avec
 * l'ancienne application uniquement).
 */
export function vatReferentialFromCsv(text: string): VatReferential {
  const rows = parseCsv(text.replace(/^﻿/, ""), sniffDelimiter(text));
  const headers = (rows[0] ?? []).map((header) => header.trim().toLowerCase());
  const index = (name: string) => headers.indexOf(name);
  const result: VatReferential = {};
  for (const row of rows.slice(1)) {
    const client = row[index("client")]?.trim();
    if (!client) continue;
    const submitted = ["oui", "yes", "y", "true", "1", "soumis"].includes(
      (row[index("soumis_tva")] ?? "").trim().toLowerCase(),
    );
    const raw = (row[index("taux")] ?? "").trim();
    let rate: Dec;
    if (!raw) rate = pd(submitted ? "0.20" : "0.00");
    else {
      const text = raw.replace(/ /g, "").replace(",", ".");
      const value = pd(text.replace(/%$/, ""));
      rate = text.endsWith("%") || value.gt(1) ? value.div(100) : value;
    }
    result[norm(client)] = { rate: rate.toFixed(), name: client, invoiceDate: null, invoiceId: null };
  }
  return result;
}
