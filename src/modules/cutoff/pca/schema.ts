import type { TableSpec } from "../core/detection";
import type { ColumnDef } from "../core/engine";

/** Schéma PCA (onglet PCA du classeur de référence, `cutoff/schema.py`). */

export const PCA_COLUMNS = [
  "Client",
  "N° facture",
  "Montant HT",
  "Code analytique",
  "Date début",
  "Date fin",
  "Jours",
  "Prorata",
  "CA P/L",
  "PCA bilan",
  "Compte",
] as const;
export const PCA_CALCULATED_COLUMNS = ["Jours", "Prorata", "CA P/L", "PCA bilan"] as const;
export const PCA_TECHNICAL_COLUMNS = ["Source", "Ligne fichier"] as const;
export const PCA_ALL_COLUMNS = [...PCA_COLUMNS, ...PCA_TECHNICAL_COLUMNS] as const;

export const ACCOUNT_PCA = "4871";
export const PCA_JOURNAL_CODE = "SIT";
export const PCA_PNL_CATEGORY = "Destination P&L";
export const ALLOWED_PCA_REVENUE_ACCOUNTS = ["706", "7069"] as const;

export function pcaPieceLabel(month: string | number): string {
  return `PCA ${month}`;
}

/**
 * Libellé de ligne : 7 premiers caractères du client et numéro de facture
 * complet (`format_excel` reproduit le `RIGHT 9` historique du classeur).
 */
export function pcaLineLabel(client: unknown, invoice: unknown, formatExcel = false): string {
  const clientText = String(client ?? "")
    .trim()
    .slice(0, 7);
  let invoiceText = String(invoice ?? "").trim();
  if (formatExcel) invoiceText = invoiceText.slice(-9);
  return `${clientText} ${invoiceText}`.trim();
}

export const PCA_GRID_COLUMNS: ColumnDef[] = [
  { key: "Client", kind: "text", width: 190 },
  { key: "N° facture", kind: "text", width: 150 },
  { key: "Montant HT", kind: "money", width: 130 },
  { key: "Code analytique", kind: "text", width: 140 },
  { key: "Date début", kind: "date", width: 116 },
  { key: "Date fin", kind: "date", width: 116 },
  { key: "Jours", kind: "integer", calculated: true, width: 72 },
  { key: "Prorata", kind: "ratio", calculated: true, width: 92 },
  { key: "CA P/L", kind: "money", calculated: true, width: 130 },
  { key: "PCA bilan", kind: "money", calculated: true, width: 130 },
  { key: "Compte", kind: "account", width: 96, options: ALLOWED_PCA_REVENUE_ACCOUNTS },
];

export const PCA_SPEC: TableSpec = {
  nom: "PCA",
  champs: [
    { key: "client", libelle: "Client", synonymes: ["Customer"], obligatoire: true, type: "texte" },
    {
      key: "n_facture",
      libelle: "N° facture",
      synonymes: ["N facture", "Numéro de facture", "Invoice number", "Facture"],
      type: "texte",
    },
    {
      key: "montant_ht",
      libelle: "Montant HT",
      synonymes: ["HT", "Amount ex VAT", "Montant hors taxe"],
      obligatoire: true,
      type: "montant",
    },
    {
      key: "code_analytique",
      libelle: "Code analytique",
      synonymes: ["Analytique", "Analytic code"],
      type: "code",
    },
    {
      key: "date_debut",
      libelle: "Date début",
      synonymes: ["Début", "Date debut", "Start date"],
      obligatoire: true,
      type: "date",
    },
    { key: "date_fin", libelle: "Date fin", synonymes: ["Fin", "End date"], obligatoire: true, type: "date" },
    {
      key: "compte",
      libelle: "Compte",
      synonymes: ["Compte général", "N° compte", "Account"],
      type: "compte",
    },
    { key: "jours", libelle: "Jours", type: "texte", role: "controle" },
    { key: "prorata", libelle: "Prorata", type: "texte", role: "controle" },
    { key: "ca_pl", libelle: "CA P/L", synonymes: ["CA PL"], type: "montant", role: "controle" },
    { key: "pca_bilan", libelle: "PCA bilan", synonymes: ["PCA"], type: "montant", role: "controle" },
  ],
  indicesNomFeuille: ["pca", "produits constates d'avance", "produits constates d avance"],
  colonnesSignature: ["n facture", "jours", "prorata", "ca p/l", "pca bilan"],
  colonnesSignatureNegative: ["tva", "ttc", "libelle facture"],
};
