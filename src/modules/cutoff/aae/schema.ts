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
