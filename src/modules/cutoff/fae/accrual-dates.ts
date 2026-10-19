import { addDays, addMonths, type IsoDate, type IsoMonth, lastDay } from "@/lib/core/dates";

/** Dates d'un accrual Power BI : calcul pur, partagé entre le serveur et la grille d'édition. */

export type AccrualOverride = { invoiceDate?: IsoDate | null; datePaymentExpected?: IsoDate | null };

/** Date de facturation par défaut : fin du mois qui suit le mois de clôture. */
export function defaultInvoiceDate(month: IsoMonth): IsoDate {
  return lastDay(addMonths(month, 1));
}

/**
 * Date de facturation (saisie, sinon date par défaut) et date de paiement prévue (saisie, sinon
 * date de facturation + délai moyen de paiement du client ; vide si le délai est inconnu).
 */
export function resolveAccrualDates(input: {
  delayDays: number | null;
  fallbackInvoiceDate: IsoDate;
  override?: AccrualOverride;
}): { invoiceDate: IsoDate; datePaymentExpected: IsoDate | null } {
  const { delayDays, override } = input;
  const invoiceDate = override?.invoiceDate ?? input.fallbackInvoiceDate;
  if (override && override.datePaymentExpected !== undefined) {
    return { invoiceDate, datePaymentExpected: override.datePaymentExpected };
  }
  return { invoiceDate, datePaymentExpected: delayDays === null ? null : addDays(invoiceDate, delayDays) };
}
