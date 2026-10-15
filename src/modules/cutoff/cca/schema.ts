import type { TableSpec } from "../core/detection";
import type { ColumnDef } from "../core/engine";

/** Schéma CCA côté achats (`cutoff/schema.py`, `cutoff/cca_import.py`). */

export const CCA_COLUMNS = [
  "Date facture",
  "Fournisseur",
  "Date début",
  "Date fin",
  "N° compte",
  "Montant HT",
  "Analytique",
  "Jours période",
  "Jours restants",
  "Prorata",
  "CCA",
  "Charge de l'exercice",
  "CCA forcé",
  "Note",
] as const;
export const CCA_CALCULATED_COLUMNS = [
  "Jours période",
  "Jours restants",
  "Prorata",
  "CCA",
  "Charge de l'exercice",
] as const;
export const CCA_TECHNICAL_COLUMNS = ["Source", "Ligne fichier", "Statut"] as const;
export const CCA_ALL_COLUMNS = [...CCA_COLUMNS, ...CCA_TECHNICAL_COLUMNS] as const;

/** Clé technique : CCA calculé avant forçage (jamais affichée ni exportée). */
export const CCA_CALCULATED_KEY = "__cca_calcule";

export const CCA_ACCOUNT = "486";
export const CCA_JOURNAL_CODE = "SIT";
export const CCA_PNL_CATEGORY = "Destination P&L";
export const CCA_EXPENSE_ACCOUNT_PATTERN = "^6\\d{2,5}$";
export const CCA_LONG_PERIOD_DAYS = 730;
export const CCA_MIN_INVOICE_DATE = "2000-01-01";
export const CCA_FORCE_ENABLED = true;
export const CCA_REJECT_NEGATIVE_HT = true;

export function ccaPieceLabel(month: string | number): string {
  return `CCA ${month}`;
}

export const CCA_GRID_COLUMNS: ColumnDef[] = [
  { key: "Date facture", kind: "invoiceDate", width: 116, placeholder: "AAAA-MM-JJ ou FNP" },
  { key: "Fournisseur", kind: "text", width: 220 },
  { key: "Date début", kind: "date", width: 116 },
  { key: "Date fin", kind: "date", width: 116 },
  { key: "N° compte", kind: "account", width: 100, help: "Compte de charge de classe 6" },
  { key: "Montant HT", kind: "money", width: 130 },
  { key: "Analytique", kind: "text", width: 140 },
  { key: "Jours période", kind: "integer", calculated: true, width: 92 },
  { key: "Jours restants", kind: "integer", calculated: true, width: 92 },
  { key: "Prorata", kind: "ratio", calculated: true, width: 92 },
  { key: "CCA", kind: "money", calculated: true, width: 130 },
  { key: "Charge de l'exercice", kind: "money", calculated: true, width: 150 },
  { key: "CCA forcé", kind: "money", width: 120, help: "Remplace le CCA calculé ; une note est obligatoire" },
  { key: "Note", kind: "text", width: 200 },
];

export const CCA_SPEC: TableSpec = {
  nom: "CCA",
  champs: [
    {
      key: "date_facture",
      libelle: "Date facture",
      synonymes: ["Date de facture", "Invoice date"],
      type: "date_ou_fnp",
    },
    {
      key: "fournisseur",
      libelle: "Fournisseurs",
      synonymes: ["Fournisseur", "Vendor", "Tiers"],
      obligatoire: true,
      type: "texte",
    },
    {
      key: "date_debut",
      libelle: "Date début",
      synonymes: ["Date debut", "Début", "Start date"],
      obligatoire: true,
      type: "date",
    },
    { key: "date_fin", libelle: "Date fin", synonymes: ["Fin", "End date"], obligatoire: true, type: "date" },
    {
      key: "n_compte",
      libelle: "N° compte",
      synonymes: ["N compte", "Compte", "Compte de charge", "Compte général", "Numéro de compte"],
      obligatoire: true,
      type: "compte",
    },
    {
      key: "montant_ht",
      libelle: "Montant HT",
      synonymes: ["HT", "Total HT", "Montant hors taxe"],
      obligatoire: true,
      type: "montant",
    },
    {
      key: "code_analytique",
      libelle: "Analytique",
      synonymes: ["Code analytique", "Axe analytique", "Analytic code"],
      type: "code",
    },
    {
      key: "jours",
      libelle: "Nombre de jours",
      synonymes: ["Jours période", "Jours"],
      type: "montant",
      role: "controle",
    },
    { key: "prorata", libelle: "Prorata", type: "montant", role: "controle" },
    {
      key: "cca",
      libelle: "CCA",
      synonymes: ["CCA calculé", "CCA calcule"],
      type: "montant",
      role: "controle",
    },
    { key: "note", libelle: "Note", synonymes: ["Notes", "Commentaire", "Commentaires"], type: "texte" },
  ],
  indicesNomFeuille: ["cca", "charges constatees d avance", "charges constatees d avance"],
  colonnesSignature: ["fournisseurs", "cca", "date facture"],
  colonnesSignatureNegative: [
    "client",
    "n facture",
    "ca p/l",
    "pca bilan",
    "tva",
    "ttc",
    "date facturation anticipee",
  ],
  emptyGapLookahead: 10,
  strictResume: true,
};
