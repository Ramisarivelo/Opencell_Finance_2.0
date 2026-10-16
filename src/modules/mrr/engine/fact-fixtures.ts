import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { allocateInvoice, classifyInvoice } from "./actuals";

/**
 * Fabrique de lignes Fact_Revenue SYNTHÉTIQUES (tests et scripts de développement uniquement) : reproduit
 * le modèle réel où une ligne de facture couvrant plusieurs mois est répétée pour chaque `Period`, avec
 * son MRR mensuel dans la colonne `MRR`. Le MRR des lignes Licensing est le montant réparti sur la période
 * de service ; les lignes PS / autres portent un MRR nul. Ne sert JAMAIS au calcul de l'application.
 */
export function periodRows(invoice: FactRevenueLine): FactRevenueLine[] {
  if (classifyInvoice(invoice) !== "licensing") {
    const month = invoice.periodStartDate?.slice(0, 7) ?? invoice.invoiceDate?.slice(0, 7) ?? null;
    return [{ ...invoice, period: month, periodMonth: month, mrr: "0.00" }];
  }
  const { allocations } = allocateInvoice(invoice);
  if (allocations.length === 0) return [{ ...invoice, period: null, periodMonth: null, mrr: "0.00" }];
  return allocations.map(({ month, amount }) => ({
    ...invoice,
    period: `${month}-01`,
    periodMonth: month,
    mrr: amount.toFixed(2),
  }));
}

export function periodRowsOf(invoices: FactRevenueLine[]): FactRevenueLine[] {
  return invoices.flatMap(periodRows);
}
