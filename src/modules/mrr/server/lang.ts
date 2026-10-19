import "server-only";
import { getLocale } from "next-intl/server";
import type { Lang } from "../i18n";

/** Langue de l'interface côté serveur (Server Actions, routes) ; français hors contexte de requête (tests). */
export async function currentLang(): Promise<Lang> {
  try {
    return (await getLocale()) === "en" ? "en" : "fr";
  } catch {
    return "fr";
  }
}
