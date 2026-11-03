import type { Locale } from "./config";
import enAccess from "./messages/en/access.json";
import enBilling from "./messages/en/billing.json";
import enClients from "./messages/en/clients.json";
import enCutoff from "./messages/en/cutoff.json";
import enMrr from "./messages/en/mrr.json";
import enOverdue from "./messages/en/overdue.json";
import enPrediction from "./messages/en/prediction.json";
import enShell from "./messages/en/shell.json";
import frAccess from "./messages/fr/access.json";
import frBilling from "./messages/fr/billing.json";
import frClients from "./messages/fr/clients.json";
import frCutoff from "./messages/fr/cutoff.json";
import frMrr from "./messages/fr/mrr.json";
import frOverdue from "./messages/fr/overdue.json";
import frPrediction from "./messages/fr/prediction.json";
import frShell from "./messages/fr/shell.json";

/**
 * Un fichier de messages par module (espace de noms) et par langue : chaque module ne modifie que
 * ses propres fichiers `messages/<langue>/<module>.json`. L'anglais est la référence : le test
 * `messages.test.ts` vérifie que le français porte exactement les mêmes clés.
 */
export const MESSAGES = {
  en: {
    shell: enShell,
    prediction: enPrediction,
    access: enAccess,
    mrr: enMrr,
    billing: enBilling,
    clients: enClients,
    cutoff: enCutoff,
    overdue: enOverdue,
  },
  fr: {
    shell: frShell,
    prediction: frPrediction,
    access: frAccess,
    mrr: frMrr,
    billing: frBilling,
    clients: frClients,
    cutoff: frCutoff,
    overdue: frOverdue,
  },
} satisfies Record<Locale, Record<string, unknown>>;

export type Messages = (typeof MESSAGES)["en"];
