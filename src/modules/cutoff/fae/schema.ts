import type { ColumnDef } from "../core/engine";

/** Schéma FAE (`cutoff/schema.py`). */

export const FAE_COLUMNS = [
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
  "Date facturation anticipée",
  "Raisons",
  "Actions",
] as const;
export const FAE_CALCULATED_COLUMNS = ["TVA", "TTC"] as const;
export const FAE_REQUIRED_COLUMNS = ["Client", "Libellé facture", "Montant HT", "N° compte"] as const;

export const ACCOUNT_FAE_RECEIVABLE = "4181";
export const ACCOUNT_FAE_VAT = "44587";
export const FAE_JOURNAL_CODE = "SIT";
export const FAE_PNL_CATEGORY = "Destination P&L";
export const ALLOWED_FAE_REVENUE_ACCOUNTS = ["706"] as const;
/** Taux appliqué à un client absent du référentiel, modifiable dans la grille. */
export const DEFAULT_UNKNOWN_CLIENT_VAT = "0.20";

export function faePieceLabel(month: string | number): string {
  return `FAE ${month}`;
}

export const FAE_GRID_COLUMNS: ColumnDef[] = [
  { key: "Client", kind: "text", width: 170 },
  { key: "Libellé facture", kind: "text", width: 300 },
  { key: "Montant HT", kind: "money", width: 124 },
  { key: "Code analytique", kind: "text", width: 132 },
  {
    key: "TVA %",
    kind: "rate",
    width: 92,
    help: "Vide : taux Fact_Revenue du client (20 % pour un nouveau client). Saisir 20 %, 0,2 ou 0 % pour forcer.",
  },
  { key: "TVA", kind: "money", calculated: true, width: 112 },
  { key: "TTC", kind: "money", calculated: true, width: 124 },
  { key: "N° compte", kind: "account", width: 96, options: ALLOWED_FAE_REVENUE_ACCOUNTS },
  { key: "Date début", kind: "date", width: 112 },
  { key: "Date fin", kind: "date", width: 112 },
  { key: "Date facturation anticipée", label: "Facturation anticipée", kind: "date", width: 132 },
  { key: "Raisons", kind: "text", width: 160 },
  { key: "Actions", kind: "text", width: 160 },
  { key: "Source", kind: "text", readOnly: true, width: 200 },
];
