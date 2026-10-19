import { type EditMeta, editSummary } from "./engine/edit";
import { type Lang, mrrFormat, mrrT } from "./i18n";

/**
 * Texte d'une entrée du journal dans la langue de l'interface.
 *
 * Le journal conserve toujours un `summary` en français (trace d'audit stable), plus :
 * - `meta` pour les éditions (`mrr.edit`, `mrr.undo`) : la phrase est reconstruite par `editSummary` ;
 * - `msg` (`detail.msg`) pour les autres actions : `{ code, params }` rendu par le message
 *   `journal.<code>`. Convention des paramètres : un nom qui finit par `Month` est un mois ISO affiché
 *   en toutes lettres (« décembre 2027 » / « December 2027 »), un nom qui finit par `Money` est un montant.
 * Une entrée plus ancienne (sans `meta` ni `msg`) retombe sur le `summary` enregistré.
 */
export type JournalMsg = { code: string; params?: Record<string, string | number> };

export type JournalEntryLike = {
  kind: string;
  summary: string;
  msg?: JournalMsg | null;
  meta?: EditMeta | null;
};

export function journalText(entry: JournalEntryLike, lang: Lang): string {
  const t = mrrT(lang);
  if (entry.meta && (entry.kind === "mrr.edit" || entry.kind === "mrr.undo")) {
    return editSummary(entry.meta, lang);
  }
  if (entry.msg && t.has(`journal.${entry.msg.code}`)) {
    const f = mrrFormat(lang);
    const params: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(entry.msg.params ?? {})) {
      if (key.endsWith("Month") && typeof value === "string") params[key] = f.month(value, true);
      else if (key.endsWith("Money")) params[key] = f.money(value, 0);
      else params[key] = value;
    }
    return t(`journal.${entry.msg.code}`, params);
  }
  return entry.summary;
}
