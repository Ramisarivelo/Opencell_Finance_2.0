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

/**
 * Sous-catégories de revenu (Revenue sub-category) du modèle, proposées par défaut à la création d'une ligne,
 * en plus de celles déjà utilisées : un nouveau code n'a pas d'historique, l'utilisateur choisit alors dans ce
 * menu plutôt que de retaper. Licences, hébergement et support d'abord pour le SU (MRR), services d'abord
 * pour le PS ; la liste complète reste proposée des deux côtés.
 */
export const REVENUE_SUB_CATEGORIES = {
  licensing: [
    "License Enterprise",
    "License Enterprise SaaS",
    "License AI",
    "License Market Communications",
    "Saas Hosting",
  ],
  support: [
    "Advanced Support",
    "Extended Support",
    "FDE Support",
    "Product Support",
    "Solution Support",
    "Integration Support",
  ],
  services: [
    "Expertise Services",
    "Training Services",
    "Product Services",
    "Solution Services",
    "Fixed Fee Integration Services",
    "Time & Materials Integration Services",
  ],
} as const;

/** Sous-catégories par défaut d'une ligne SU (MRR) ou PS, dans l'ordre de pertinence. */
export function defaultSubCategories(kind: "SU" | "PS"): string[] {
  const { licensing, support, services } = REVENUE_SUB_CATEGORIES;
  return kind === "SU" ? [...licensing, ...support, ...services] : [...services, ...support, ...licensing];
}

/** Options du menu « sous-catégorie » : valeurs déjà utilisées, puis la liste par défaut (sans doublon). */
export function subCategoryOptions(
  used: string[],
  kind: "SU" | "PS",
): { value: string; isDefault: boolean }[] {
  const out = new Map<string, { value: string; isDefault: boolean }>();
  for (const value of used) {
    const text = value.trim();
    if (text && !out.has(norm(text))) out.set(norm(text), { value: text, isDefault: false });
  }
  for (const value of defaultSubCategories(kind)) {
    if (!out.has(norm(value))) out.set(norm(value), { value, isDefault: true });
  }
  return [...out.values()];
}

export type PsCodeSuggestion = {
  code: string;
  projectName: string | null;
  /** `counterpart` : code du même projet de l'autre type (SU ↔ PS) qui manque encore ; `next` : nouveau numéro. */
  kind: "counterpart" | "next";
};

const PREFIXED = /^(SU|PS)([A-Z0-9]{3,})-(.+)$/i;

/** Décompose un code de facture « PSIDF-FR-012 » : préfixe, trigramme, reste (« FR-012 »). */
function splitCode(code: string): { prefix: string; trigram: string; rest: string } | null {
  const match = PREFIXED.exec(code.trim());
  if (!match || match[2].length !== 3) return null;
  return { prefix: match[1].toUpperCase(), trigram: match[2].toUpperCase(), rest: match[3] };
}

/**
 * Codes proposés pour un client à la création d'une ligne (`prefix` = PS pour les services, SU pour le MRR) :
 * 1. le pendant de chaque projet de l'autre type sans code de ce type (même code de base, même nom) ;
 * 2. le prochain numéro libre du trigramme du client (« PSIDF-FR-013 » après « …-012 »), tous préfixes et
 *    tous clients confondus, car le numéro de projet est commun au code SU et au code PS.
 */
export function suggestPsCodes(
  client: string,
  projects: Pick<PsCatalogProject, "client" | "projectCode" | "projectName">[],
  prefix: "SU" | "PS" = "PS",
): PsCodeSuggestion[] {
  const other = prefix === "PS" ? "SU" : "PS";
  const key = norm(client);
  if (!key) return [];
  const known = new Set(projects.map((p) => norm(p.projectCode)));
  const mine = projects.filter((p) => norm(p.client) === key);
  const out: PsCodeSuggestion[] = [];
  const trigrams = new Map<string, Map<string, number>>();
  for (const project of mine) {
    const parts = splitCode(project.projectCode);
    if (!parts) continue;
    const countries = trigrams.get(parts.trigram) ?? new Map<string, number>();
    const country = parts.rest.split("-")[0].toUpperCase();
    countries.set(country, (countries.get(country) ?? 0) + 1);
    trigrams.set(parts.trigram, countries);
    if (parts.prefix !== other) continue;
    const code = `${prefix}${parts.trigram}-${parts.rest}`;
    if (known.has(norm(code)) || out.some((s) => norm(s.code) === norm(code))) continue;
    out.push({ code, projectName: project.projectName, kind: "counterpart" });
  }
  for (const [trigram, countries] of trigrams) {
    const country = [...countries.entries()].sort((a, b) => b[1] - a[1])[0][0];
    let max = 0;
    let width = 3;
    for (const project of projects) {
      const parts = splitCode(project.projectCode);
      if (!parts || parts.trigram !== trigram) continue;
      const [codeCountry, number] = parts.rest.split("-");
      if (codeCountry?.toUpperCase() !== country || !/^\d+$/.test(number ?? "")) continue;
      max = Math.max(max, Number(number));
      width = Math.max(width, number.length);
    }
    let next = max + 1;
    let code = `${prefix}${trigram}-${country}-${String(next).padStart(width, "0")}`;
    while (known.has(norm(code))) {
      next += 1;
      code = `${prefix}${trigram}-${country}-${String(next).padStart(width, "0")}`;
    }
    out.push({ code, projectName: null, kind: "next" });
  }
  return out;
}
