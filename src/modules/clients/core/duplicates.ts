import { compactKey } from "./keys";

/**
 * Doublons probables : fiches dont le nom ne diffère que par la forme juridique, la casse, la
 * ponctuation ou des mots vides (« Acme SAS », « ACME », « Acme Group »). Aucune fusion automatique :
 * l'utilisateur confirme dans l'interface.
 */
export function findDuplicateGroups<T extends { id: string; name: string }>(customers: T[]): T[][] {
  const byKey = new Map<string, T[]>();
  for (const customer of customers) {
    // Sans espaces : « Bpifrance » et « BPI FRANCE » se rejoignent.
    const key = compactKey(customer.name).replaceAll(" ", "");
    if (key === "") continue;
    byKey.set(key, [...(byKey.get(key) ?? []), customer]);
  }
  return [...byKey.values()]
    .filter((group) => group.length > 1)
    .map((group) => [...group].sort((a, b) => a.name.localeCompare(b.name, "fr")))
    .sort((a, b) => a[0].name.localeCompare(b[0].name, "fr"));
}
