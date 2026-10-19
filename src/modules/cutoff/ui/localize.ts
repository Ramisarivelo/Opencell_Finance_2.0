import type { Problem } from "../core/types";
import { columnLabel } from "./columns";

/**
 * Traduction des phrases produites côté serveur ou par les moteurs (en français) au moment de
 * l'affichage. Les phrases d'origine restent en français : elles sont stockées (état d'extraction,
 * brouillons), comparées par les tests et exportées. L'interface les traduit ici, par code
 * (`Problem`) ou, pour les textes libres des intégrations Pennylane, par motif connu.
 * Un texte inconnu s'affiche tel quel (français) plutôt que d'être perdu.
 */

/** Traducteur de l'espace de noms « cutoff » (volontairement large : les clés sont dynamiques). */
// biome-ignore lint/suspicious/noExplicitAny: signature next-intl générique, clés dynamiques.
export type Translator = ((key: string, values?: Record<string, any>) => string) & {
  has: (key: string) => boolean;
};

type Pattern = readonly [RegExp, string, (readonly string[])?];

/** Phrases libres des intégrations (erreurs, avertissements, motifs de quarantaine, grand livre). */
const PATTERNS: readonly Pattern[] = [
  // --- erreurs de saisie / lecture des valeurs (core/parsing, fae/calc, pca/calc)
  [
    /^Date invalide \(formats attendus JJ\/MM\/AAAA, JJ\/MM\/AA ou AAAA-MM-JJ\) : (.*)\.$/,
    "server.parse.dateFormat",
    ["value"],
  ],
  [/^Date (?:invalide|illisible) : (.*)\.$/i, "server.parse.date", ["value"]],
  [/^date illisible : (.*)$/, "server.parse.date", ["value"]],
  [/^Date invalide\.$/, "server.parse.dateBare"],
  [/^Numéro de série Excel invalide : (.*)\.$/, "server.parse.excelSerial", ["value"]],
  [/^Date de facturation illisible : (.*)\.$/, "server.parse.billingDate", ["value"]],
  [/^Montant invalide : (.*)\.$/, "server.parse.amount", ["value"]],
  [/^Taux de TVA illisible : (.*)\.$/, "server.parse.vatUnreadable", ["value"]],
  [/^Taux de TVA hors de 0 à 100 % : (.*)\.$/, "server.parse.vatRange", ["value"]],
  [/^La date de fin doit être postérieure ou égale à la date de début\.$/, "server.parse.endBeforeStart"],
  [/^(.+) invalide : (.*)\.$/, "server.parse.fieldInvalid", ["field", "value"]],
  [/^(.+) obligatoire\.$/, "server.parse.fieldRequired", ["field"]],
  [/^La date de clôture est obligatoire\.$/, "server.parse.closingRequired"],
  [/^Date de clôture invalide : (.*)$/, "server.parse.closingInvalid", ["value"]],

  // --- connecteur Pennylane
  [/^PENNYLANE_API_TOKEN est absent\.$/, "server.pennylane.tokenMissing"],
  [/^PENNYLANE_COMPANY_ID est absent\.$/, "server.pennylane.companyMissing"],
  [/^Le connecteur est en lecture seule/, "server.pennylane.readOnly"],
  [/^Le connecteur est en simulation/, "server.pennylane.dryRun"],
  [/^Publication en production non activée/, "server.pennylane.productionOff"],
  [/^Pennylane indisponible\.$/, "server.pennylane.unavailable"],
  [/^Requête ou filtre Pennylane invalide\.$/, "server.pennylane.http400"],
  [/^Token Pennylane absent, expiré ou invalide\.$/, "server.pennylane.http401"],
  [/^Scope API ou accès à la société Pennylane insuffisant\.$/, "server.pennylane.http403"],
  [/^Ressource Pennylane inexistante\.$/, "server.pennylane.http404"],
  [/^Conflit ou doublon distant dans Pennylane\.$/, "server.pennylane.http409"],
  [/^Limite API Pennylane atteinte/, "server.pennylane.http429"],
  [/^Incident temporaire du service Pennylane\.$/, "server.pennylane.http5xx"],
  [/^Erreur (?:API|réseau) Pennylane/, "server.pennylane.error"],
  [/^Contrôle Pennylane impossible\.$/, "server.pennylane.checkFailed"],
  [/^La société Pennylane authentifiée ne correspond pas/, "server.pennylane.companyMismatch"],
  [/^Pennylane n'est pas configuré/, "server.pennylane.notConfigured"],
  [/^Journal (\S+) introuvable dans Pennylane\.$/, "server.pennylane.journalMissing", ["code"]],
  [/^Journal (\S+) introuvable ou ambigu dans Pennylane\.$/, "server.pennylane.journalAmbiguous", ["code"]],
  [/^Plusieurs journaux (\S+) dans Pennylane/, "server.pennylane.journalAmbiguous", ["code"]],
  [
    /^Compte\(s\) (.+) absent\(s\) ou ambigu\(s\) dans le plan comptable Pennylane\.$/,
    "server.pennylane.accountsUnresolved",
    ["accounts"],
  ],
  [
    /^Compte (\S+) non résolu ou désactivé dans Pennylane\.$/,
    "server.pennylane.accountUnresolved",
    ["account"],
  ],
  [
    /^Catégorie (.+) absente ou ambiguë dans Pennylane\.$/,
    "server.pennylane.categoryUnresolved",
    ["category"],
  ],
  [/^Ligne (\d+) : code analytique absent, envoi sans catégorie\.$/, "server.warning.noAnalytic", ["line"]],
  [/^Lignes comptables identiques avec catégories différentes/, "server.warning.sameLinesDifferentCategory"],

  // --- génération et publication (entry.ts, cutoff-publishing)
  [/^Corrigez les contrôles bloquants avant de générer l'écriture\.$/, "server.entry.fixBlocking"],
  [/^Aucune ligne à écrire/, "server.entry.noLines"],
  [/^L'écriture est déséquilibrée : génération impossible\.$/, "server.entry.unbalancedGeneration"],
  [/^Confirmez explicitement la publication (\S+)\.$/, "server.entry.confirmRequired", ["type"]],
  [/^Préparation Pennylane impossible\.$/, "server.entry.preparationFailed"],
  [/^Écriture désactivée\.$/, "server.entry.writesDisabled"],
  [
    /^Écriture Pennylane (\S+) déjà créée, vérification ou analytique incomplète : (.*)\. Reprenez pour compléter sans recréer\.$/,
    "server.entry.resumeNeeded",
    ["id", "detail"],
  ],
  [
    /^Écriture (\S+) créée : affectation analytique non confirmée\. Reprenez pour compléter\.$/,
    "server.entry.analyticUnconfirmed",
    ["id"],
  ],
  [/^Écriture (\S+) créée mais date ou journal non confirmé/, "server.entry.createdUnconfirmed", ["id"]],
  [/^Écriture (\S+) créée mais lignes non conformes/, "server.entry.createdLinesMismatch", ["id"]],
  [
    /^Écriture (\S+) créée : lignes identiques avec catégories différentes/,
    "server.entry.createdAmbiguous",
    ["id"],
  ],
  [/^Une écriture (\S+) Opencell existe déjà à cette clôture/, "server.entry.alreadyExists", ["type"]],
  [
    /^Une publication (\S+) différente existe pour cette clôture/,
    "server.entry.differentPublication",
    ["type"],
  ],
  [/^Résultat du précédent envoi incertain/, "server.entry.uncertain"],
  [/^Réponse de création sans identifiant/, "server.entry.noId"],
  [/^Société différente de celle de la préparation\.$/, "server.entry.companyChanged"],
  [/^Limite du lot atteinte$/, "server.entry.batchLimit"],

  // --- API serveur
  [/^Ce brouillon a été modifié entre-temps/, "server.draftConflict"],
  [/^Origine refusée\.$/, "server.originRefused"],
  [/^Extraction introuvable\.$/, "server.extractionNotFound"],
  [/^Extraction obsolète/, "server.extractionObsolete"],
  [/^La société Pennylane a changé\.$/, "server.companyChanged"],
  [/^Un autre appel a avancé cette extraction/, "server.extractionRaced"],
  [/^Extraction PCA impossible\.$/, "server.extractionFailed"],
  [/^Corrigez les contrôles avant la simulation\.$/, "server.simulationFix"],
  [/^Enregistrez le brouillon FAE avant de le valider\.$/, "server.faeSaveFirst"],
  [/^Corrigez les contrôles bloquants avant de valider la FAE\.$/, "server.faeFixBlocking"],
  [/^Aucune ligne FAE retenue : rien à valider\.$/, "server.faeNothing"],
  [/^Détail de la facture (.+) introuvable dans le cache/, "server.cacheMiss", ["invoice"]],

  // --- extraction PCA (avertissements d'analytique, grand livre FAE)
  [/^Analytique non récupéré \((.+), HTTP (.+)\)$/, "server.analytic.notFetched", ["type", "status"]],
  [
    /^Aucune affectation analytique renvoyée par Pennylane pour cette facture\/ligne$/,
    "server.analytic.none",
  ],
  [/^Répartition P&L partielle : affectation de ligne à valider$/, "server.analytic.partial"],
  [/^Poids analytique invalide$/, "server.analytic.weight"],
  [/^Aucune affectation P&L parmi les familles reçues : (.*)$/, "server.analytic.noPnl", ["families"]],
  [/^Plusieurs affectations P&L : code de ligne à valider$/, "server.analytic.multiplePnl"],
  [/^Code analytique P&L absent ou non résolu$/, "server.analytic.unresolved"],
  [/^Ligne (\S+) : montant HT nul, négatif ou invalide, non chargée\.$/, "server.ledger.amount", ["line"]],
  [
    /^Ligne (\S+) : période invalide dans le libellé, dates laissées vides\.$/,
    "server.ledger.period",
    ["line"],
  ],
  [
    /^Ligne (\S+) : client, libellé ou code analytique absent ou ambigu, saisie obligatoire avant génération\.$/,
    "server.ledger.missing",
    ["line"],
  ],
];

/** Motifs de quarantaine / d'exclusion de l'extraction PCA (phrase entière, initiale insensible à la casse). */
const REASONS: Readonly<Record<string, string>> = {
  "facturation mensuelle exclue du PCA": "monthlyExcluded",
  "durée explicite non mensuelle retenue à contrôle": "customDuration",
  "périodicité non mensuelle retenue": "nonMonthly",
  "périodicité non reconnue": "periodicityUnknown",
  "période terminée à la clôture : aucun PCA restant": "periodEnded",
  "nom client non résolu dans le référentiel": "customerUnresolved",
  "client absent": "clientMissing",
  "montant HT invalide": "amountInvalid",
  "montant HT absent": "amountMissing",
  "compte de produit non autorisé": "accountNotAllowed",
  "ht de ligne absent : total TTC et prix unitaire non substituables": "htMissing",
  "ht de ligne non fini": "htNotFinite",
  "champs HT de ligne contradictoires": "htContradictory",
  "devise absente ou non EUR : conversion comptable à valider": "currency",
  "ht incohérent avec TTC moins TVA de la ligne": "htInconsistent",
  "ht de ligne ou contrôle TTC/TVA invalide": "htControlInvalid",
  "période non déterminée": "periodUnknown",
  "champ obligatoire non exploitable": "fieldUnusable",
  "montant HT de ligne absent ou invalide": "lineAmountInvalid",
  "libellé vide": "labelEmpty",
  "mois simple": "simpleMonth",
  "aucun intervalle de deux dates complet": "noInterval",
  "date invalide": "dateInvalid",
  "date de fin antérieure au début": "endBeforeStart",
  "dates d'imputation invalides": "imputationInvalid",
  "dates d'imputation incomplètes": "imputationIncomplete",
  "date de fin d'imputation antérieure au début": "imputationReversed",
  "règle d'abonnement mensuel Pennylane": "ruleMonthly",
  "périodicité d'abonnement hors catégories validées": "ruleOutOfScope",
  "périodicité d'abonnement sans dates de service": "ruleNoDates",
};

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** Traduit un texte serveur connu ; sinon le renvoie inchangé. */
export function localizeMessage(t: Translator, raw: string): string {
  const text = raw.replace(/^(?:Type)?Error: /, "").trim();
  for (const [re, key, names] of PATTERNS) {
    const match = re.exec(text);
    if (!match) continue;
    const values: Record<string, string> = {};
    names?.forEach((name, i) => {
      values[name] = match[i + 1] ?? "";
    });
    if (values.field) values.field = columnLabel(t, values.field);
    return t(key, values);
  }
  return text;
}

/** Traduit un motif d'extraction PCA (éventuellement composé : « motif ; motif », « X : ligne non publiable »). */
export function localizeReason(t: Translator, raw: string): string {
  if (!raw) return raw;
  if (raw.includes(" ; ")) {
    return raw
      .split(" ; ")
      .map((part) => localizeReason(t, part))
      .join("; ");
  }
  const text = raw.trim();
  const known = REASONS[lowerFirst(text)] ?? REASONS[text.toLowerCase()];
  if (known) return t(`server.reason.${known}`);
  const absent = /^période absente ou ambiguë(?: \((.*)\))?$/i.exec(text);
  if (absent) {
    return absent[1]
      ? t("server.reason.periodMissingDetail", { detail: localizeReason(t, absent[1]) })
      : t("server.reason.periodMissing");
  }
  const unpublishable = /^(.*) : ligne non publiable$/.exec(text);
  if (unpublishable) return t("server.reason.unpublishable", { reason: localizeReason(t, unpublishable[1]) });
  const conflict = /^période de ligne « (.*) » contre abonnement « (.*) »$/.exec(text);
  if (conflict) return t("server.reason.conflict", { line: conflict[1], rule: conflict[2] });
  return localizeMessage(t, text);
}

/** Référence de source d'une ligne importée (« Pennylane : <id> / ligne <n> », « Pennylane <date> / ligne <n> »). */
export function localizeSource(t: Translator, raw: string | null | undefined): string {
  if (!raw) return "—";
  const match = /^Pennylane(?: :)? (.+) \/ ligne (.+)$/.exec(raw);
  return match ? t("server.source", { ref: match[1], line: match[2] }) : raw;
}

/** Message d'un contrôle de ligne dans la langue de l'interface (code + paramètres, sinon texte d'origine). */
export function problemMessage(t: Translator, problem: Problem): string {
  let key = `validation.${problem.code}`;
  if (problem.code === "V7_VAT_MISMATCH" && !problem.params) key = "validation.V7_VAT_MISMATCH_BLOCKING";
  if (t.has(key)) return t(key, problem.params ?? {});
  return localizeMessage(t, problem.message);
}
