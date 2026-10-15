/**
 * Clé de rapprochement : minuscules, sans accents ni ponctuation
 * (port de `referential.norm` de l'ancienne application).
 */
export function norm(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/[’‘]/g, "'")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{ASCII}]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Texte nettoyé ou `null` si vide. */
export function cleanText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isNaN(value)) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

/** Neutralise l'injection de formules dans un export tableur (=, +, -, @). */
export function safeCellText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}
