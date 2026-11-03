import { norm } from "@/lib/core/text";
import type { BillingFrequency, Customer } from "./types";
import { mrrVatPercent, parseVatRate } from "./vat";

/**
 * Catalogue du référentiel pour la création de lignes dans le module MRR : propose les clients et les
 * lignes de facturation de référence (client × projet × produit, périodicité, TVA, première
 * facturation prévue) pour préremplir une ligne, y compris pour un client sans aucune facture.
 */

export type ReferentialCatalogItem = {
  client: string;
  projectCode: string;
  projectName: string | null;
  product: string;
  frequency: BillingFrequency | null;
  /** Le module MRR ne connaît que 0 % et 20 % : `null` pour tout autre taux ou un taux inconnu. */
  vatPercent: "0" | "20" | null;
  startDate: string | null;
};

export type ReferentialCatalog = {
  /** Clients actifs et prospects (les inactifs ne sont pas proposés pour une nouvelle ligne). */
  clients: string[];
  /** Lignes MRR avec un produit : une ligne MRR est identifiée par client × projet × produit. */
  items: ReferentialCatalogItem[];
  /** Projets (code, nom, TVA) de tous types de lignes : alimentent la saisie des Professional Services. */
  projects: {
    client: string;
    projectCode: string;
    projectName: string | null;
    vatPercent: "0" | "20" | null;
  }[];
};

export function buildReferentialCatalog(customers: Customer[]): ReferentialCatalog {
  const byId = new Map(customers.map((c) => [c.id, c]));
  const clients: string[] = [];
  const items: ReferentialCatalogItem[] = [];
  const projects: ReferentialCatalog["projects"] = [];
  for (const customer of customers) {
    if (customer.status === "inactive") continue;
    clients.push(customer.name);
    const billable = customer.billableCustomerId ? byId.get(customer.billableCustomerId) : undefined;
    for (const line of customer.lines) {
      if (line.status !== "active" || norm(line.projectCode) === "") continue;
      const vatPercent = mrrVatPercent(
        parseVatRate(line.vatRate) ?? parseVatRate(customer.vatRate) ?? parseVatRate(billable?.vatRate),
      );
      projects.push({
        client: customer.name,
        projectCode: line.projectCode,
        projectName: line.projectName,
        vatPercent,
      });
      if (line.kind === "mrr" && norm(line.product) !== "") {
        items.push({
          client: customer.name,
          projectCode: line.projectCode,
          projectName: line.projectName,
          product: line.product,
          frequency: line.frequency,
          vatPercent,
          startDate: line.firstBillingDate,
        });
      }
    }
  }
  return { clients, items, projects };
}
