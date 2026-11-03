import { norm } from "@/lib/core/text";
import type { ReferentialRows } from "./records";
import type { BillingFrequency } from "./types";
import { mrrVatPercent, parseVatRate } from "./vat";

/**
 * Catalogue de la base pour la création de lignes dans le module MRR : propose les clients finaux et les
 * lignes de facturation (code long × produit, périodicité, TVA, première facturation prévue) pour préremplir
 * une ligne, y compris pour un client sans aucune facture. Le « code projet » du module MRR est le code long
 * de facturation de Fact_Revenue (SU… pour le MRR, PS… pour les services).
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
  /** Clients finaux actifs et prospects (les inactifs ne sont pas proposés pour une nouvelle ligne). */
  clients: string[];
  /** Lignes MRR actives avec un produit : une ligne MRR est identifiée par client × projet × produit. */
  items: ReferentialCatalogItem[];
  /** Projets (code, nom, TVA) de tous types de lignes : alimentent la saisie des Professional Services. */
  projects: {
    client: string;
    projectCode: string;
    projectName: string | null;
    vatPercent: "0" | "20" | null;
  }[];
};

export function buildReferentialCatalog(rows: ReferentialRows): ReferentialCatalog {
  const billables = new Map(rows.billables.map((b) => [b.id, b]));
  const clients: string[] = [];
  const items: ReferentialCatalogItem[] = [];
  const projects: ReferentialCatalog["projects"] = [];
  const endById = new Map(rows.ends.map((e) => [e.id, e]));
  for (const end of rows.ends) if (end.status !== "inactive") clients.push(end.name);
  for (const line of rows.lines) {
    const end = endById.get(line.endId);
    if (!end || end.status === "inactive" || line.status !== "active" || norm(line.longCode) === "") continue;
    const billable = billables.get(line.billableId ?? end.billableId ?? "");
    const vatPercent = mrrVatPercent(parseVatRate(line.vatRate) ?? billable?.vatRate);
    projects.push({
      client: end.name,
      projectCode: line.longCode,
      projectName: line.projectName,
      vatPercent,
    });
    if (line.kind === "mrr" && norm(line.product) !== "")
      items.push({
        client: end.name,
        projectCode: line.longCode,
        projectName: line.projectName,
        product: line.product,
        frequency: line.frequency,
        vatPercent,
        startDate: line.firstBillingDate,
      });
  }
  return { clients, items, projects };
}
