import type { PowerBiAccrual } from "../accruals";
import type { Row } from "../core/types";

/**
 * Grille FAE à partir des accruals déjà enregistrés dans Neon (table `fae_accrual`, génération active).
 * La date de facturation enregistrée revient dans « Date facturation anticipée » ; la clé de la ligne est
 * conservée comme `Source`, pour qu'une régénération retrouve les mêmes identifiants.
 */
export function rowsFromAccruals(accruals: PowerBiAccrual[]): Row[] {
  return accruals.map((line) => ({
    Client: line.endCustomer,
    "Libellé facture": line.label,
    "Montant HT": line.baseAmountExVat,
    "Code analytique": line.longCode,
    "TVA %": line.vatRate,
    "N° compte": line.account ?? "706",
    "Date début": line.periodStartDate,
    "Date fin": line.periodEndDate,
    "Date facturation anticipée": line.invoiceDate,
    Raisons: null,
    Actions: null,
    Source: line.key,
  }));
}

/** Au moins une ligne FAE porte une date de facturation prévisionnelle : Power BI devient l'action principale. */
export function hasForecastInvoiceDate(rows: readonly Row[]): boolean {
  return rows.some((row) => {
    const value = row["Date facturation anticipée"];
    return typeof value === "string" && value.trim() !== "";
  });
}
