import { norm } from "@/lib/core/text";

/**
 * Catalogues proposés à la saisie des Professional Services : clients, projets (code + nom) et
 * sous-catégories de revenu. Ils viennent des factures de Power BI (Fact_Revenue) et des lignes déjà
 * présentes dans la version, pour que l'utilisateur choisisse une valeur existante plutôt que de la retaper.
 */
export type PsCatalogProject = {
  client: string;
  projectCode: string;
  projectName: string | null;
  vatPercent: "0" | "20" | null;
};

export type PsCatalog = {
  clients: string[];
  projects: PsCatalogProject[];
  /** Sous-catégories de revenu (colonne « produit » des Professional Services). */
  products: string[];
};

export const EMPTY_PS_CATALOG: PsCatalog = { clients: [], projects: [], products: [] };

type Known = {
  client?: string | null;
  projectCode?: string | null;
  projectName?: string | null;
  product?: string | null;
  vatPercent?: "0" | "20" | null;
};

const byText = (a: string, b: string) => a.localeCompare(b, "fr", { sensitivity: "base", numeric: true });

/** Réunit un catalogue de base (Power BI) et les valeurs déjà utilisées dans la version ouverte. */
export function mergePsCatalog(base: PsCatalog | null, used: { lines: Known[]; ps: Known[] }): PsCatalog {
  const clients = new Map<string, string>();
  const projects = new Map<string, PsCatalogProject>();
  const products = new Map<string, string>();
  const addClient = (value?: string | null) => {
    const text = value?.trim();
    if (text && !clients.has(norm(text))) clients.set(norm(text), text);
  };
  const addProduct = (value?: string | null) => {
    const text = value?.trim();
    if (text && !products.has(norm(text))) products.set(norm(text), text);
  };
  const addProject = (item: Known) => {
    const client = item.client?.trim();
    const code = item.projectCode?.trim();
    if (!client || !code) return;
    const key = `${norm(client)}\u0000${norm(code)}`;
    const existing = projects.get(key);
    const name = item.projectName?.trim() || null;
    if (!existing) {
      projects.set(key, {
        client,
        projectCode: code,
        projectName: name,
        vatPercent: item.vatPercent ?? null,
      });
    } else {
      existing.projectName ||= name;
      existing.vatPercent ??= item.vatPercent ?? null;
    }
  };
  for (const client of base?.clients ?? []) addClient(client);
  for (const project of base?.projects ?? []) {
    addClient(project.client);
    addProject(project);
  }
  for (const product of base?.products ?? []) addProduct(product);
  for (const row of used.ps) {
    addClient(row.client);
    addProject(row);
    addProduct(row.product);
  }
  // Les lignes MRR fournissent clients et projets ; leur « produit » est une offre de licence, pas une
  // sous-catégorie de Professional Services : il n'alimente donc pas les produits proposés.
  for (const line of used.lines) {
    addClient(line.client);
    addProject(line);
  }
  return {
    clients: [...clients.values()].sort(byText),
    projects: [...projects.values()].sort(
      (a, b) => byText(a.client, b.client) || byText(a.projectCode, b.projectCode),
    ),
    products: [...products.values()].sort(byText),
  };
}
