import type { TableSpec } from "../core/detection";
import type { ColumnDef } from "../core/engine";

/**
 * Schéma FNP (factures non parvenues, `cutoff/schema.py`). Les colonnes
 * calculées restent dans la grille pour la traçabilité mais sont toujours
 * recalculées. « N° compte » et « Calcul HT » sont textuels pour préserver
 * les zéros significatifs et les expressions saisies. « Taux TVA (%) » est
 * en points de pourcentage (0,5 = 0,5 %).
 */

export const FNP_COLUMNS = [
  "Description",
  "N° compte",
  "Code analytique",
  "Calcul HT",
  "Montant HT",
  "Taux TVA (%)",
  "TVA forcée",
  "TVA",
  "TTC",
  "Note",
] as const;
export const FNP_CALCULATED_COLUMNS = ["TVA", "TTC"] as const;
export const FNP_TECHNICAL_COLUMNS = ["Source", "Ligne fichier", "Statut"] as const;
export const FNP_ALL_COLUMNS = [...FNP_COLUMNS, ...FNP_TECHNICAL_COLUMNS] as const;

/** Clé technique (jamais affichée ni exportée) portant l'erreur de calcul d'une ligne. */
export const FNP_ERROR_KEY = "__erreur_calcul";

export const FNP_ACCOUNT_PATTERN = "^6\\d{2,5}$";
export const FNP_FORBIDDEN_ACCOUNTS = ["4081", "445860"] as const;
export const FNP_COMMON_VAT_RATES = [0, 2.1, 5.5, 10, 20] as const;
export const FNP_LINE_TOLERANCE = "0.01";
export const FNP_TOTAL_TOLERANCE = "0.05";
export const FNP_DEBT_ACCOUNT = "4081";
export const FNP_VAT_ACCOUNT = "445860";
export const FNP_JOURNAL_CODE = "SIT";
export const FNP_PNL_CATEGORY = "Destination P&L";
export const FNP_PIECE_LABEL_TEMPLATE = "FNP {month}";
export const FNP_VAT_LABEL = "TVA sur FNP";
export const FNP_DEFAULT_VAT_RATE = "20";

export const FNP_GRID_COLUMNS: ColumnDef[] = [
  { key: "Description", kind: "text", width: 260 },
  { key: "N° compte", kind: "account", width: 104, placeholder: "62266" },
  { key: "Code analytique", kind: "text", width: 140 },
  {
    key: "Calcul HT",
    kind: "expression",
    width: 170,
    placeholder: "15000/12*MOIS",
    help: "Expression arithmétique (+, -, *, /, parenthèses, MOIS = mois de clôture).",
  },
  {
    key: "Montant HT",
    kind: "money",
    width: 130,
    help: "Résultat de Calcul HT lorsqu'une expression est saisie ; modifier le montant efface l'expression.",
  },
  { key: "Taux TVA (%)", kind: "percentage", width: 96 },
  {
    key: "TVA forcée",
    kind: "money",
    width: 120,
    help: "Remplace la TVA calculée ; une note est obligatoire.",
  },
  { key: "TVA", kind: "money", calculated: true, width: 120 },
  { key: "TTC", kind: "money", calculated: true, width: 130 },
  { key: "Note", kind: "text", width: 240 },
];

export const FNP_SPEC: TableSpec = {
  nom: "FNP",
  champs: [
    { key: "calcul_ht", libelle: "Calcul HT", synonymes: ["Expression HT", "Calcul"], type: "texte" },
    {
      key: "description",
      libelle: "Description",
      synonymes: ["Libellé", "Libelle", "Désignation", "Objet"],
      obligatoire: true,
      type: "texte",
    },
    {
      key: "n_compte",
      libelle: "N° compte",
      synonymes: ["N compte", "Compte", "Compte général", "Numéro de compte"],
      obligatoire: true,
      type: "compte",
    },
    {
      key: "code_analytique",
      libelle: "Code analytique",
      synonymes: ["Analytique", "Axe analytique", "Section analytique"],
      type: "code",
    },
    {
      key: "montant_ht",
      libelle: "Montant HT",
      synonymes: ["HT", "Total HT", "Base HT", "Montant hors taxe"],
      obligatoire: true,
      type: "montant",
    },
    {
      key: "taux_tva",
      libelle: "Taux TVA (%)",
      synonymes: ["Taux TVA", "TVA %", "% TVA", "Taux de TVA"],
      obligatoire: true,
      type: "taux",
    },
    { key: "tva_forcee", libelle: "TVA forcée", synonymes: ["TVA forcee"], type: "montant" },
    { key: "tva", libelle: "TVA", synonymes: ["Montant TVA"], type: "montant", role: "controle" },
    {
      key: "ttc",
      libelle: "TTC",
      synonymes: ["Total TTC", "Montant TTC"],
      type: "montant",
      role: "controle",
    },
    {
      key: "note",
      libelle: "Note",
      synonymes: ["Notes", "Commentaire", "Commentaires", "Questions/ commentaires Opencell"],
      type: "texte",
    },
  ],
  indicesNomFeuille: ["fnp", "factures non parvenues", "factures non parvenue"],
  colonnesSignature: ["description", "taux tva", "code analytique", "ttc"],
  colonnesSignatureNegative: [
    "fournisseurs",
    "date debut",
    "date fin",
    "prorata",
    "cca",
    "client",
    "n facture",
    "pca bilan",
    "date facturation anticipee",
  ],
  emptyGapLookahead: 10,
  strictResume: true,
};
