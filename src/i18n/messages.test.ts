import { describe, expect, it } from "vitest";
import { MESSAGES } from "./messages";

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, value);
    else for (const [k, v] of flatten(value, path)) out.set(k, v);
  }
  return out;
}

/** Noms des arguments ICU `{nom}` (hors mots-clés plural/select et leurs branches). */
function args(message: string): string[] {
  const names = new Set<string>();
  for (const match of message.matchAll(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:,|\})/g)) names.add(match[1]);
  return [...names].sort();
}

describe("messages : l'anglais et le français sont alignés", () => {
  for (const namespace of Object.keys(MESSAGES.en) as (keyof typeof MESSAGES.en)[]) {
    const en = flatten(MESSAGES.en[namespace] as Tree);
    const fr = flatten(MESSAGES.fr[namespace] as Tree);

    it(`${namespace} : mêmes clés dans les deux langues`, () => {
      const missingInFr = [...en.keys()].filter((k) => !fr.has(k));
      const missingInEn = [...fr.keys()].filter((k) => !en.has(k));
      expect({ missingInFr, missingInEn }).toEqual({ missingInFr: [], missingInEn: [] });
    });

    it(`${namespace} : mêmes arguments dans chaque message`, () => {
      const diff = [...en.entries()]
        .filter(([key, text]) => fr.has(key) && args(text).join() !== args(fr.get(key) as string).join())
        .map(([key]) => key);
      expect(diff).toEqual([]);
    });

    it(`${namespace} : aucun message vide`, () => {
      const empty = [...en, ...fr].filter(([, text]) => text.trim() === "").map(([key]) => key);
      expect(empty).toEqual([]);
    });
  }
});

/** Chemins des clés contenant un point (réservé à l'imbrication par next-intl : il fait échouer le rendu). */
function dottedKeys(tree: Tree, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const path = prefix ? `${prefix} > ${key}` : key;
    const own = key.includes(".") ? [path] : [];
    return typeof value === "string" ? own : [...own, ...dottedKeys(value, path)];
  });
}

describe("messages : clés valides pour next-intl", () => {
  for (const lang of ["en", "fr"] as const) {
    it(`${lang} : aucune clé ne contient de point`, () => {
      expect(dottedKeys(MESSAGES[lang] as Tree)).toEqual([]);
    });
  }
});
