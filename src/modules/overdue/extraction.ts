/**
 * Lecture paginée stricte d'une liste Pennylane, conservée telle quelle pour
 * l'extraction PCA du cut-off (`src/app/api/cutoff/pca/route.ts`), qui l'importe
 * encore d'ici. Le module « Factures en retard » n'utilise plus ce fichier :
 * voir `@/lib/integrations/pennylane/overdue`. À déplacer vers un module commun
 * lors de la prochaine intégration.
 */

/** Sous-ensemble du client Pennylane utilisé (implémenté par `PennylaneClient`). */
export type PennylaneReader = {
  get<T = unknown>(
    path: string,
    params?: Record<string, string | number | boolean | undefined | null>,
  ): Promise<T>;
  getCurrentCompany(): Promise<{ id: string; name: string }>;
};

type Raw = Record<string, unknown>;

export type PageResult = { items: Raw[]; next: string | null };

/** Lit et valide une page (port des contrôles de `all_pages`). */
export async function readPage(
  reader: PennylaneReader,
  path: string,
  params: Record<string, string | number>,
  cursor: string | null,
  seenCursors: Set<string>,
): Promise<PageResult> {
  const page = await reader.get<Raw>(path, { limit: 100, ...params, ...(cursor ? { cursor } : {}) });
  if (!page || typeof page !== "object" || Array.isArray(page) || !Array.isArray(page.items)) {
    throw new Error(`Référentiel illisible : ${path}`);
  }
  const items = page.items as unknown[];
  if (items.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new Error(`Ligne invalide : ${path}`);
  }
  const more = page.has_more;
  const next = page.next_cursor;
  if (more === false && !next) return { items: items as Raw[], next: null };
  if (more !== true || !next || seenCursors.has(String(next))) {
    throw new Error(`Pagination incomplète : ${path}`);
  }
  seenCursors.add(String(next));
  return { items: items as Raw[], next: String(next) };
}
