import type { Gap, LineKind, LineStatus } from "./types";

/**
 * Données manquantes d'une ligne pour que la facturation prévisionnelle n'ait rien à demander :
 * client facturé, TVA, et pour une ligne MRR : périodicité et première facturation. Seules les lignes
 * actives sont contrôlées ; les Professional Services (facturés au projet) n'ont ni périodicité ni
 * première facturation à renseigner.
 */
export function lineGaps(line: {
  kind: LineKind;
  status: LineStatus;
  hasBillable: boolean;
  effectiveVatRate: string | null;
  frequency: string | null;
  firstBillingDate: string | null;
}): Gap[] {
  if (line.status !== "active") return [];
  const gaps: Gap[] = [];
  if (!line.hasBillable) gaps.push("billable");
  if (line.effectiveVatRate === null) gaps.push("vat");
  if (line.kind === "mrr") {
    if (!line.frequency) gaps.push("frequency");
    if (!line.firstBillingDate) gaps.push("firstBilling");
  }
  return gaps;
}

/** Un client facturé sans TVA bloque toutes ses lignes. */
export function billableGaps(billable: { vatRate: string | null }): Gap[] {
  return billable.vatRate === null ? ["vat"] : [];
}
