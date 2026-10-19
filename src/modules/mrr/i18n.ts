import { createTranslator } from "next-intl";
import enMrr from "@/i18n/messages/en/mrr.json";
import frMrr from "@/i18n/messages/fr/mrr.json";
import { type Format, makeFormat } from "@/lib/core/format";

/**
 * Traduction hors React du module MRR : le moteur, le dépôt et les actions serveur produisent des
 * phrases (erreurs, avertissements, résumés du journal) sans contexte de rendu. Le français reste la
 * langue par défaut pour que les tests du moteur et les textes du journal restent stables.
 * Les messages vivent uniquement dans `src/i18n/messages/<langue>/mrr.json`.
 */
export type Lang = "en" | "fr";

function createMrrTranslator(lang: Lang): MrrTranslator {
  const translator = createTranslator({
    locale: lang,
    messages: { mrr: lang === "fr" ? frMrr : enMrr },
    namespace: "mrr",
    // Un message manquant ne doit jamais casser une édition : on renvoie la clé.
    onError: () => undefined,
    getMessageFallback: ({ namespace, key }) => `${namespace}.${key}`,
  });
  return translator as unknown as MrrTranslator;
}

/** Traducteur à clés libres (les clés du moteur sont composées dynamiquement : `edit.ofType.${type}`). */
export type MrrTranslator = ((key: string, values?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};

const translators = new Map<Lang, MrrTranslator>();

/** Traducteur `t("clé", { args })` de l'espace de noms `mrr` (même API que `useTranslations("mrr")`). */
export function mrrT(lang: Lang = "fr"): MrrTranslator {
  let translator = translators.get(lang);
  if (!translator) {
    translator = createMrrTranslator(lang);
    translators.set(lang, translator);
  }
  return translator;
}

export function mrrFormat(lang: Lang = "fr"): Format {
  return makeFormat(lang);
}
