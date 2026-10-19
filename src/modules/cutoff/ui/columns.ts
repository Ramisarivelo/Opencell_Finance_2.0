import type { Translator } from "./localize";

/**
 * En-têtes de colonnes : la clé métier française (`Montant HT`…) reste l'identifiant des données,
 * des exports Excel et du brouillon ; seul l'affichage est traduit, via `columns.<identifiant>`.
 */
const COLUMN_IDS: Readonly<Record<string, string>> = {
  Client: "client",
  "N° facture": "invoiceNo",
  "Libellé facture": "invoiceLabel",
  "Montant HT": "amountExclVat",
  "Code analytique": "analyticCode",
  "Date début": "startDate",
  "Date fin": "endDate",
  Jours: "days",
  Prorata: "prorata",
  "CA P/L": "plRevenue",
  "PCA bilan": "pcaBalance",
  Compte: "account",
  "N° compte": "accountNo",
  "TVA %": "vatRate",
  TVA: "vat",
  TTC: "total",
  "Date facturation anticipée": "earlyBillingDate",
  Raisons: "reasons",
  Actions: "actions",
  Source: "source",
  "Ligne fichier": "fileLine",
};

/** En-tête traduit d'une colonne ; la clé d'origine si elle est inconnue. */
export function columnLabel(t: Translator, key: string): string {
  const id = COLUMN_IDS[key];
  return id ? t(`columns.${id}`) : key;
}
