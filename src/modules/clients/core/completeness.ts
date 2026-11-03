import type { BillingLine, Customer, Gap } from "./types";

/**
 * Données manquantes d'une fiche pour que la facturation prévisionnelle n'ait rien à demander :
 * TVA, et pour chaque ligne active : code projet (lignes MRR), périodicité, première facturation.
 * Un client inactif ou prospect n'est pas contrôlé.
 */
export function customerGaps(customer: Pick<Customer, "status" | "vatRate" | "lines">): Gap[] {
  if (customer.status !== "active") return [];
  const gaps = new Set<Gap>();
  const active = customer.lines.filter((line) => line.status === "active");
  if (customer.vatRate === null && (active.length === 0 || active.some((line) => line.vatRate === null)))
    gaps.add("vat");
  for (const line of active) for (const gap of lineGaps(line)) gaps.add(gap);
  return [...gaps];
}

export function lineGaps(
  line: Pick<BillingLine, "kind" | "projectCode" | "frequency" | "firstBillingDate">,
): Gap[] {
  const gaps: Gap[] = [];
  if (line.kind === "mrr" && line.projectCode === "") gaps.push("projectCode");
  if (line.kind === "mrr" && line.frequency === null) gaps.push("frequency");
  if (line.kind === "mrr" && line.firstBillingDate === null) gaps.push("firstBilling");
  return gaps;
}
