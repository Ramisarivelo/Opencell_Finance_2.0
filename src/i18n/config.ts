export const LOCALES = ["en", "fr"] as const;
export type Locale = (typeof LOCALES)[number];
/** Langue par défaut de l'application : l'anglais. L'utilisateur change dans le menu du profil. */
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "locale";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}
