import type { Format } from "@/lib/core/format";

type Translate = {
  (key: string, values?: Record<string, string | number>): string;
  has(key: string): boolean;
};

/** Paramètres ISO à mettre en forme selon la langue : dates, mois, montants. */
const DATE_KEYS = new Set(["date", "start", "end", "lastDate"]);
const MONTH_KEYS = new Set(["month", "fromMonth", "toMonth"]);
const AMOUNT_KEYS = new Set(["amount"]);

type IssueLike = { code: string; message: string; params?: Record<string, string | number> };

/**
 * Texte d'une anomalie dans la langue de l'interface : le message est retrouvé par son `code`
 * (`issues.<code>`) et rempli avec `params` ; à défaut (code inconnu), le message d'origine
 * (français) est affiché tel quel.
 */
export function issueText(t: Translate, f: Format, issue: IssueLike): string {
  const base = `issues.${issue.code}`;
  const key = !issue.params && t.has(`${base}_SOURCE`) ? `${base}_SOURCE` : base;
  if (!t.has(key)) return issue.message;
  const values: Record<string, string | number> = {};
  for (const [name, raw] of Object.entries(issue.params ?? {})) {
    if (typeof raw === "string" && raw !== "" && DATE_KEYS.has(name)) values[name] = f.date(raw);
    else if (typeof raw === "string" && raw !== "" && MONTH_KEYS.has(name)) values[name] = f.month(raw);
    else if (AMOUNT_KEYS.has(name)) values[name] = f.number(raw);
    else values[name] = name === "mode" && raw === "" ? "none" : raw;
  }
  try {
    return t(key, values);
  } catch {
    return issue.message;
  }
}
