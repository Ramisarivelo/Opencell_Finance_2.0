import { norm } from "@/lib/core/text";
import type { LineKind } from "./types";

/**
 * Codes de facturation. Un projet porte un code de base (IDF-FR-XXX : trigramme du client, pays, projet)
 * et deux codes de facture : `SU` + base pour l'abonnement (MRR) et `PS` + base pour les Professional
 * Services. Fact_Revenue ne connaît que les codes de facture (SUIDF-FR-XXX, PSIDF-FR-XXX).
 *
 * Les codes sont la clé FIABLE d'un client final : son nom est parfois mal saisi dans les factures
 * (un client facturé écrit à la place du client final), jamais son code.
 */

export type InvoicePrefix = "SU" | "PS";

/** Longueur d'un trigramme client : un premier segment de ce nombre de caractères est un code de BASE. */
const TRIGRAM_LENGTH = 3;

/**
 * Préfixe de facture (SU / PS) d'un code long, `null` pour les autres codes (NA…, XF…, FA…, RD…, SA…).
 * Un code de facture est le préfixe suivi du trigramme (« SUIDF »), donc plus long qu'un trigramme : « PSA-FR-001 »
 * est le code de base du client de trigramme PSA (Stellantis), pas un code PS.
 */
export function invoicePrefix(longCode: string | null | undefined): InvoicePrefix | null {
  const first = String(longCode ?? "")
    .trim()
    .toUpperCase()
    .split("-")[0];
  if (first.length <= TRIGRAM_LENGTH) return null;
  if (/^SU[A-Z0-9]/.test(first)) return "SU";
  if (/^PS[A-Z0-9]/.test(first)) return "PS";
  return null;
}

/** Type de ligne d'un code de facture : SU → MRR, PS → PS, autre → inconnu. */
export function kindOfCode(longCode: string | null | undefined): LineKind | null {
  const prefix = invoicePrefix(longCode);
  return prefix === "SU" ? "mrr" : prefix === "PS" ? "ps" : null;
}

/** Code de base d'un code de facture : « SUIDF-FR-XXX » → « IDF-FR-XXX » (inchangé sans préfixe SU / PS). */
export function baseCodeOf(longCode: string | null | undefined): string {
  const code = String(longCode ?? "").trim();
  return invoicePrefix(code) ? code.slice(2) : code;
}

/** Code court de facturation : premier segment du code long (« SUIDF-FR-XXX » → « SUIDF »). */
export function shortCodeOf(longCode: string | null | undefined): string {
  return String(longCode ?? "")
    .trim()
    .split("-")[0];
}

/** Trigramme du client d'un code de facture : « SUIDF-FR-XXX » → « IDF » (« IDF-FR-XXX » → « IDF »). */
export function trigramOf(longCode: string | null | undefined): string {
  const short = shortCodeOf(longCode);
  return (invoicePrefix(short) ? short.slice(2) : short).toUpperCase();
}

/** Code de facture d'un projet : SU + base pour le MRR, PS + base pour les services. */
export function invoiceCodeOf(baseCode: string, kind: LineKind): string {
  const base = baseCode.trim();
  if (invoicePrefix(base)) return base;
  return `${kind === "mrr" ? "SU" : "PS"}${base}`;
}

/** Clé de comparaison d'un code (insensible à la casse et à la ponctuation). */
export const codeKey = (code: unknown): string => norm(code);
