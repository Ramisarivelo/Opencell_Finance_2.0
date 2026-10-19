/**
 * Règle du MRR négatif (validée) : un MRR NÉGATIF sur un mois postérieur à la clôture bloque la
 * génération, sauf pour les clients NBN et NBI dont les avoirs prévisionnels sont attendus.
 */

export const NEGATIVE_MRR_CODE = "NEGATIVE_MRR_FUTURE";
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
