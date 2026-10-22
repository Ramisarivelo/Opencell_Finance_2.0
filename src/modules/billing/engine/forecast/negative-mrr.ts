/**
 * Règle du MRR négatif (validée) : un MRR NÉGATIF sur un mois postérieur à la clôture bloque la
 * génération, sauf pour les clients NBN et NBI dont les avoirs prévisionnels sont attendus.
 */
export { isNegativeAllowedCustomer } from "@/lib/core/negative-customer";

export const NEGATIVE_MRR_CODE = "NEGATIVE_MRR_FUTURE";
