/**
 * Clients NBN et NBI : leurs avoirs (MRR négatif, notamment en downsell) sont attendus et
 * ne donnent lieu à aucun avertissement, ni dans la facturation prévisionnelle ni dans le module MRR.
 */
const ALLOWED_TOKENS = new Set(["nbn", "nbi"]);

/**
 * Le client (colonne `End customer`) est-il NBN ou NBI ? Comparaison sans casse ni accents, par mot
 * entier : « NBN », « NBN Co », « nbi », « NBN-Co » (mots séparés par des espaces ou de la ponctuation)
 * sont acceptés ; « Banbnx » ne l'est pas.
 */
export function isNegativeAllowedCustomer(endCustomer: string | null | undefined): boolean {
  if (!endCustomer) return false;
  const tokens = endCustomer
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens.some((token) => ALLOWED_TOKENS.has(token));
}
