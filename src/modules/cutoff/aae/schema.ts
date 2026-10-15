import type { TableSpec } from "../core/detection";
import type { ColumnDef } from "../core/engine";

/** Schéma AAE (onglet AAE du classeur de référence, `cutoff/schema.py`). */

export const AAE_COLUMNS = [
  "Client",
  "Libellé facture",
  "Montant HT",
  "Code analytique",
  "TVA %",
  "TVA",
  "TTC",
  "N° compte",
  "Date début",
  "Date fin",
  "Raisons",
  "Actions",
] as const;
export const AAE_CALCULATED_COLUMNS = ["TVA", "TTC"] as const;
export const AAE_TECHNICAL_COLUMNS = ["Source", "Ligne fichier"] as const;
export const AAE_ALL_COLUMNS = [...AAE_COLUMNS, ...AAE_TECHNICAL_COLUMNS] as const;

export const AAE_JOURNAL_CODE = "SI";
export const AAE_PNL_CATEGORY = "PL";
export const ACCOUNT_AAE_RECEIVABLE = "419800";
export const ACCOUNT_AAE_VAT = "445871";
export const ALLOWED_AAE_REVENUE_ACCOUNTS = ["706", "7069"] as const;
export const AAE_CLIENT_PREFIX_LENGTH = 12;
export const AAE_LABEL_SEPARATOR = " - ";
export const AAE_EXCEL_LABEL_SEPARATOR = " -  ";

export function aaePieceLabel(month: string | number): string {
  return `AAE ${month}`;
}

export const AAE_GRID_COLUMNS: ColumnDef[] = [
  { key: "Client", kind: "text", width: 190 },
  { key: "Libellé facture", kind: "text", width: 280 },
  { key: "Montant HT", kind: "money", width: 130 },
  { key: "Code analytique", kind: "text", width: 140 },
  { key: "TVA %", kind: "rate", width: 92 },
  { key: "TVA", kind: "money", calculated: true, width: 120 },
  { key: "TTC", kind: "money", calculated: true, width: 130 },
  { key: "N° compte", kind: "account", width: 96, options: ALLOWED_AAE_REVENUE_ACCOUNTS },
  { key: "Date début", kind: "date", width: 116 },
  { key: "Date fin", kind: "date", width: 116 },
  { key: "Raisons", kind: "text", width: 200 },
  { key: "Actions", kind: "text", width: 200 },
];

export const AAE_SPEC: TableSpec = {
  nom: "AAE",
  champs: [
    {
      key: "client",
      libelle: "Client",
      synonymes: ["Customer", "Nom client", "Tiers", "Raison sociale"],
      obligatoire: true,
      type: "texte",
    },
    {
      key: "libelle_facture",
      libelle: "Libellé facture",
      synonymes: ["Libelle facture", "Libellé", "Désignation", "Description", "Objet"],
      obligatoire: true,
      type: "texte",
    },
    {
      key: "montant_ht",
      libelle: "Montant HT",
      synonymes: ["HT", "Total HT", "Base HT", "Montant hors taxe"],
      obligatoire: true,
      type: "montant",
    },
    {
      key: "code_analytique",
      libelle: "Code analytique",
      synonymes: ["Analytique", "Section analytique"],
      type: "code",
    },
    { key: "tva_pct", libelle: "TVA %", synonymes: ["Taux TVA", "% TVA", "Taux de TVA"], type: "taux" },
    { key: "tva", libelle: "TVA", synonymes: ["Montant TVA"], type: "montant", role: "controle" },
    {
      key: "ttc",
      libelle: "TTC",
      synonymes: ["Total TTC", "Montant TTC"],
      type: "montant",
      role: "controle",
    },
    {
      key: "n_compte",
      libelle: "N° compte",
      synonymes: ["N compte", "Compte", "Compte général", "Numéro de compte"],
      type: "compte",
    },
    {
      key: "date_debut",
      libelle: "Date début",
      synonymes: ["Date debut", "Début", "Start date"],
      type: "date",
    },
    { key: "date_fin", libelle: "Date fin", synonymes: ["Date fin", "Fin", "End date"], type: "date" },
    { key: "raisons", libelle: "Raisons", synonymes: ["Raison", "Motif"], type: "texte" },
    { key: "actions", libelle: "Actions", synonymes: ["Action", "Action à effectuer"], type: "texte" },
  ],
  indicesNomFeuille: ["aae", "avoirs a etablir", "avoirs etablir"],
  colonnesSignature: ["libelle facture", "tva pct", "raisons", "actions"],
  colonnesSignatureNegative: ["date facturation anticipee", "jours", "prorata", "ca p l", "pca bilan"],
  emptyGapLookahead: 10,
};
