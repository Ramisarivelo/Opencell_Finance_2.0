import { norm } from "@/lib/core/text";

/**
 * Clés de rapprochement des clients. `norm` (minuscules, sans accents ni ponctuation) est la clé
 * exacte, la même que partout dans l'application. `compactKey` retire en plus les mentions de forme
 * juridique et les mots vides : elle sert uniquement à repérer des doublons probables.
 */

export const customerKey = (name: unknown): string => norm(name);

const NOISE = new Set([
  "sas",
  "sasu",
  "sarl",
  "eurl",
  "sa",
  "sci",
  "snc",
  "scop",
  "ltd",
  "limited",
  "llc",
  "inc",
  "corp",
  "gmbh",
  "ag",
  "bv",
  "nv",
  "spa",
  "srl",
  "plc",
  "group",
  "groupe",
  "holding",
  "the",
  "le",
  "la",
  "les",
  "de",
  "du",
  "des",
  "et",
  "and",
]);

export function compactKey(name: unknown): string {
  // « S.A.S. » → « SAS » avant la normalisation, qui sinon l'éclaterait en lettres isolées.
  const key = norm(typeof name === "string" ? name.replace(/(?<=\b\p{L})\.(?=\p{L}\b|\s|$)/gu, "") : name);
  const kept = key.split(" ").filter((token) => token !== "" && !NOISE.has(token));
  return kept.length > 0 ? kept.join(" ") : key;
}

/** Identité d'une ligne de facturation dans une fiche : code projet + produit normalisés. */
export const lineKeyOf = (projectCode: unknown, product: unknown): string =>
  `${norm(projectCode)}|${norm(product)}`;
