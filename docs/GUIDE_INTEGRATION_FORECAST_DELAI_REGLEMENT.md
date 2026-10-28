# Guide d’intégration — Prévision du règlement client dans BIOS

Application : `C:\Projet_Analyse_Survie\Opencell_Finance_BIOS`  
Moteur : `analyses/Forecast_delai_reglement/` dans cette application  
Inventaire réalisé le 26/10/2026. Livrable documentaire uniquement.

## 1. Objectif et hypothèse

Intégrer à `/prediction` une interface native TypeScript permettant de choisir la clôture, extraire les données Power BI, geler les sources, calculer les dates de paiement prévues des événements Forecast impayés futurs, expliquer les résultats et les exporter. Respecter les mêmes composants, styles, droits et conventions que les autres modules BIOS.

**Hypothèse demandée : les blocages statistiques et métier actuels sont supposés résolus avant activation.** Cela permet de planifier les travaux ; ce document ne modifie aucun rapport T11–T16 et ne les déclare pas effectivement validés. À la recette, fournir les preuves réelles : modèle/version approuvés, évaluation indépendante, suivi prospectif et validation humaine. Ne jamais forcer un indicateur de publication pour satisfaire cette hypothèse.

La mise à disposition des estimations dans l’application ne signifie aucune écriture Power BI ou Pennylane. Le module ne modifie pas les sources ni les écritures comptables.

## 2. Inventaire vérifié dans le dépôt

Les chemins sont relatifs à la racine BIOS. Les fichiers proposés dans les sections suivantes sont à créer.

| Sujet | Existant vérifié | Conséquence |
|---|---|---|
| Stack | package.json : Next.js 16.4.0, React 19.3.0, TypeScript, pnpm 12.11.2 | Utiliser l’App Router existant |
| Interface | Tailwind, shadcn/Base UI, Lucide, Sonner | Réutiliser les composants, sans iframe Streamlit |
| Page | src/app/(app)/prediction/page.tsx affiche ComingSoon | Remplacer le contenu par un workspace dédié |
| Menu | src/modules/registry.ts : /prediction, statut soon | Pas de deuxième menu ; live après recette |
| Shell | src/app/(app)/layout.tsx et components/shell/app-sidebar.tsx | Conserver sidebar, topbar, contenu maximal 1360 px |
| Design | src/app/globals.css : BIOS Glass Corporate v3.1 | Tokens, surfaces glass, thèmes existants |
| Accès | lib/server/session.ts et lib/core/roles.ts | Gardes serveur viewer/editor/admin |
| Langues | src/i18n/messages/fr et en ; useFormat | Traductions et formatage partagés |
| Stockage | Drizzle, PostgreSQL/Neon, audit_log | Ajouter les tables métier ; réutiliser l’audit |
| Réel Power BI | lib/integrations/powerbi/fact-revenue.ts filtre Pennylane/Legacy | Historique, pas population Forecast |
| Prévisionnel | fact-forecast.ts : NOT_REAL = tout sauf Pennylane/Legacy | Plus large que Forecast : filtre strict requis |
| Contrat Forecast | fact-forecast-parse.ts | Compléter identifiants facture/événement, statut paiement, échéance et devise |
| Snapshot commun | lib/db/schema/shared.ts conserve le dernier snapshot réel | Prévoir des archives immuables propres aux runs |
| Déploiement | vercel.json configure Next.js et migrations au build | Worker Python séparé du frontend |
| Dossier scientifique | Forecast_delai_reglement déjà copié | Une copie n’est pas un service intégré |
| Adaptateur copié | opencell_integration/prediction_adapter.py | Baseline de démonstration en mode ombre, pas sélecteur hybride de production |

AGENTS.md demande de consulter `node_modules/next/dist/docs/` avant les modifications applicatives. Cette lecture reste obligatoire au début de l’implémentation ; ce guide ne modifie pas le code Next.js.

## 3. Contrat métier

### Date cible

La sortie est **Date payment expected**, date estimée de paiement d’un événement de facturation prévisionnelle.

**Date paid est la date réelle observée.** Inconnue pour le Forecast à la prédiction, elle n’est ni variable explicative Forecast ni colonne à remplir avec une estimation. Les règlements historiques qualifiés connus à la clôture servent à apprendre et à calculer l’historique client. Les paiements futurs servent seulement à l’évaluation ultérieure.

Lorsque le délai validé part de la date de facture : `date prévue = date de facture prévue + délai prédit`. Ne pas remplacer arbitrairement cette origine par l’échéance. P50 est une médiane, pas une moyenne.

Préserver une éventuelle date théorique source dans `sourceExpectedPaymentDate`, séparée de `predictedDatePaymentExpected`. Aucun écrasement silencieux.

### Population et scénarios

À la clôture C : Source normalisée égale à Forecast, statut explicitement impayé et date de facture strictement après C. Statut vide/inconnu ou identité ambiguë : revue. `false` signifie impayé seulement pour un indicateur paid documenté.

Les retards restent dans /retards. Legacy, Pennylane et Accrual ne sont pas à prédire ici. Legacy/Pennylane désignent les historiques disponibles dans Power BI : aucun accès direct à l’API Pennylane requis.

Une prédiction par événement, propagée à ses scénarios : Board Forecast, Sales Funnels et anciens scénarios présents. Absence de Worst case non bloquante. La clé commune exclut montants et scénarios. Plusieurs événements du même client peuvent avoir des dates différentes.

Vérifier la portée de Key (ligne, période ou scénario). Ne jamais utiliser l’index du DataFrame comme identité durable. Consolider l’historique au grain facture avant médianes/effectifs/entraînement : répétitions par période et scénario ne sont pas des paiements indépendants.

### Sélecteur médiane/modèle

Appliquer exclusivement les règles approuvées : médiane prioritaire pour les profils suffisamment fournis/stables ; modèle si la validation du profil et les règles de confiance le justifient. Seuils et replis issus du manifeste approuvé. Une probabilité Cox/RSF n’est pas automatiquement la confiance dans l’exactitude de la date. Sans repli approuvé : date nulle et motif, pas d’estimation forcée.

## 4. Architecture cible proposée

```text
Navigateur /prediction : interface BIOS
  -> Next.js : session, droits, contrat Zod
  -> extraction Power BI et gel des sources
  -> job persistant
  -> worker Python : moteur, prétraitement et règles approuvés
  -> PostgreSQL : états, événements/scénarios, résultats et audit
  -> stockage privé durable : sources, manifests et exports
  -> Next.js : consultation paginée, revue et export
```

Le moteur reste Python et l’interface TypeScript. Sur Vercel, ne pas supposer un venv Windows, child_process ou un disque durable disponibles. Déployer un worker Python séparé. En local, un worker CLI peut lire la même file en base.

Transport proposé : file persistante. HTTP interne reste une option à spécifier avec authentification et dépendances versionnées ; aucun framework HTTP Python n’est présumé installé. Ne pas réentraîner à chaque clic. Charger uniquement des artefacts approuvés avec hash, version et prétraitement ; ne jamais désérialiser un pickle utilisateur.

### Arborescence des ajouts proposés

```text
src/modules/payment-prediction/
  contracts.ts                 # Zod, JSON versionné
  source-mapper.ts             # sources -> contrat moteur
  actions.ts                   # opérations serveur
  service.ts                   # orchestration
  repository.ts                # transactions
  errors.ts                    # codes, causes et solutions
  workspace.tsx                # interface BIOS
  ui/
    source-step.tsx
    closing-filters.tsx
    progress.tsx
    summary.tsx
    results-table.tsx
    event-details.tsx
    review-panel.tsx
  export/workbook.ts
src/lib/db/schema/payment-prediction.ts
src/lib/integrations/payment-prediction/client.ts
src/app/api/prediction/runs/route.ts
src/app/api/prediction/runs/[runId]/route.ts
src/app/api/prediction/runs/[runId]/results/route.ts
src/app/api/prediction/runs/[runId]/review/route.ts
src/app/api/prediction/runs/[runId]/export/route.ts
analyses/Forecast_delai_reglement/
  src/opencell_payment/        # moteur existant conservé
  serving/                    # frontière de service à créer
    contracts.py
    predictor.py
    worker.py
  tests/
```

Ne pas déplacer brutalement les recherches existantes. Nettoyage des copies anciennes après vérification des imports/provenances, dans une tâche séparée.

## 5. Contrats de données

### Entrée

Séparer historicalInvoices et forecastEvents. Ne pas transmettre le Forecast filtré comme historique : la démonstration Streamlit copiée présente ce risque.

| Champ | Règle |
|---|---|
| contractVersion, runId, closingDate | Obligatoires ; arrêté fin de mois valide |
| sourceSnapshotId, sourceSha256, extractedAt | Provenance et horodatage UTC |
| modelVersion, rulesVersion, featureVersion | Versions figées/approuvées |
| eventId, scenario, clientId | Identité nécessaire ; ambiguïté en revue |
| invoiceId, invoiceLineId, sourceKey | Préserver les valeurs réelles ; numéro absent nul |
| source, paymentStatus, invoiceDate | Périmètre ; valeur invalide signalée |
| project, longCode, catégories | Selon les exigences exactes du moteur |
| dueDate, paymentTerms | Préserver ; traitement des manquants validé |
| currency, montants | Synthèses monétaires : devise et décimaux exacts |
| datePaid historique | Résultat connu à l’arrêté, absent des variables Forecast |
| sourceExpectedPaymentDate | Date théorique distincte de la sortie |

Le manifeste du moteur fixe les variables nécessaires. Aucune valeur métier ne doit être inventée. Les imputations apprises font partie du modèle versionné.

### Sortie JSON proposée

```typescript
type PredictionRow = {
  runId: string;
  eventId: string;
  scenario: string;
  clientId: string;
  invoiceId: string | null;
  predictedDatePaymentExpected: string | null; // YYYY-MM-DD
  sourceExpectedPaymentDate: string | null;
  predictedDelayDays: number | null;
  method: "CLIENT_MEDIAN" | "COX" | "RSF" | "APPROVED_FALLBACK" | null;
  status: "ESTIMATED" | "REVIEW" | "UNAVAILABLE" | "OUT_OF_SCOPE";
  reasonCodes: string[];
  historyInvoiceCount: number;
  confidence: { kind: string; value: number | null; calibrated: boolean } | null;
  interval: { lower: string; upper: string; level: number } | null;
  modelVersion: string;
  rulesVersion: string;
};
```

Mapper les variantes actuelles Predicted payment date/Prediction method vers ce contrat unique. Libellé : « Date de paiement prévue — Date payment expected ». Aucun champ ne remplit Date paid.

Intervalle indisponible = null ; ne pas inventer ± un nombre fixe de jours. Une correction humaine éventuelle utilise manualExpectedPaymentDate séparée, avec auteur/motif ; la prédiction initiale reste immuable.

## 6. API, jobs et stockage

États : QUEUED -> EXTRACTING -> VALIDATING -> PREDICTING -> CHECKING -> COMPLETED, avec FAILED/CANCELLED. Validation humaine séparée : PENDING/APPROVED/REJECTED.

| Route proposée | Usage et droits |
|---|---|
| POST /api/prediction/runs | requireEditor ; 202 avec runId |
| GET /api/prediction/runs/[runId] | requireUser et accès au run ; état/progression |
| GET .../[runId]/results | Résultats paginés, filtres/tri validés |
| POST .../[runId]/review | Éditeur autorisé ; décision auditée |
| GET .../[runId]/export | Accès autorisé et journalisé |

Contrôler chaque accès côté serveur, pas uniquement les boutons. Respecter l’isolation par société si plusieurs périmètres existent. Viewer consulte sans créer de run. Worker authentifié, entrées bornées, aucun chemin ou commande shell libre issu du navigateur. Aucun secret NEXT_PUBLIC_.

Tables proposées :

- prediction_run : acteur/périmètre, arrêté, états, versions, idempotence, progression et validation.
- prediction_snapshot : brut privé, hash, provenance, actualisation/extraction, contrôles.
- prediction_event : estimation par événement/run, méthode, motifs, historique et statut.
- prediction_event_scenario : scénarios et montants/références propres.
- prediction_observation : paiement observé et preuve de rapprochement/revue.
- audit_log existant : lancements, échecs, validations et exports.

Unicités (run_id,event_id) et (run_id,event_id,scenario), transactions, pas de cascade depuis le snapshot partagé remplaçable. Clé de calcul : hashes de contenu + clôture + versions modèle/règles/variables. Distinguer contenu et horodatage pour l’idempotence.

Un refresh navigateur ne relance pas le calcul. Les filtres d’affichage ne modifient pas les historiques. Archives privées immuables. Montants via helpers money/Decimal ; dates métier SQL date ; traces UTC. Les scénarios ne sont pas des encaissements additionnables.

## 7. Extraction complète et gel

1. Réutiliser powerbiConfig() et le client serveur existants.
2. Distinguer refresh du modèle, extraction API et gel ; afficher leurs dates.
3. Extraire réel et Forecast strict dans le même run. Vérifier que le modèle n’a pas changé entre les extractions ; sinon reprendre le lot.
4. Compléter le contrat Forecast sans casser MRR ; préserver identifiants/statut/échéance/devise.
5. Ne pas confondre NOT_REAL et Forecast. Statut inconnu en revue.
6. Réutiliser le partitionnement de fact-forecast.ts et les constantes du client ; vérifier aussi la limite en octets et les erreurs dans HTTP 200. Aucune extraction tronquée déclarée réussie.
7. Contrôler partitions, effectifs attendus/reçus, doublons, dates min/max, nulls critiques et totaux comparables par source/scénario/devise.
8. Archiver brut et manifeste : SHA-256, requête/version, dataset, acteur, dates et statistiques.

Une extraction récente ne signifie pas que les factures réelles sont récentes : afficher dernière facture et dernier paiement disponibles. Un snapshot courant remplaçable ne suffit pas à reproduire un ancien run. Un gel tardif ou rejeu conserve son vrai statut ; l’heure de gel seule ne prouve pas la disponibilité à l’arrêté.

## 8. Design et parcours BIOS

Réutiliser PageHeader, shell, composants de components/ui, Lucide et Sonner. Tokens de globals.css : `.glass`, `text-ink`, `text-muted-foreground`, `bg-brand-tint`. Accent orange --brand #e8702a, encre #14201d, canevas #eef0ec : employer les variables/classes au lieu de dupliquer les valeurs.

Conserver Schibsted/Plex Mono, thème sombre et responsive. Vérifier les API Base UI des composants. FR/EN via next-intl et useFormat.

Parcours :

1. Source/arrêté : mois, provenance, actualisation, « Extraire et préparer ».
2. Contrôles : effectifs, événements distincts, scénarios, anomalies.
3. Calcul explicite : version, progression, durée réelle, annulation contrôlée.
4. Résultats : synthèse, tableau paginé et détail explicatif.
5. Revue/export : acteur, motif et fichier traçable.

Années dynamiques (année courante ±1 et accès aux anciennes), arrêté fin de mois ; pas de liste figée à 2026. Filtres sur une ligne à plusieurs colonnes : client, projet/code, scénario, méthode, statut, période prévue ; repli responsive et état conservé.

Tableau : n° d’affichage, client, code projet, événement/facture, scénario, facture prévue, Date payment expected, méthode, nombre de factures historiques, statut. Le numéro d’affichage n’est pas l’identité métier. Largeurs lisibles, pagination serveur et détail accessible au clavier.

Cinq premiers messages puis « Détails » repliable, cause et solution. Distinguer source absente, aucun éligible, modèle indisponible et erreur de calcul. Confiance faible expliquée en texte, pas couleur seule.

Durée issue des horodatages serveur du job ; pourcentage seulement si total mesurable. S’inspirer de billing/ui/load-animation.tsx sans coupler les modules. Les dates restent des estimations, sans promesse d’exactitude individuelle.

## 9. Écarts du code de démonstration à traiter

Ces corrections techniques restent nécessaires même sous l’hypothèse de validation métier :

1. Streamlit n’est pas un service Next.js ; son appel peut transmettre le Forecast filtré comme historique.
2. prediction_adapter.py calcule les statistiques sur les lignes brutes sans consolidation explicite facture. Trois lignes ne prouvent pas trois paiements.
3. Identité via Key puis index : pas de garantie commune aux scénarios.
4. Plusieurs noms de date de sortie : mapping unique requis.
5. Contrôleur T15 : CSV au premier niveau ; préparateur : sous-dossiers datés. Harmoniser la découverte.
6. Préparateur : écrasement possible du snapshot/registre ; rendre le gel immuable.
7. Contrôle structurel T15 insuffisant pour prouver maturité, signatures, rapprochement et absence de fuite.
8. Exécution après clôture ≠ preuve prospective : vérifier gel et sources connus avant observation.

## 10. Suivi prospectif

Conserver sources, sorties et versions avant observation ; nouveau calcul = nouveau run. Relier événement Forecast -> facture réelle -> paiement observé par identifiants et preuves. Ne pas supposer que la ligne Forecast recevra Date paid : le paiement peut apparaître sur une autre ligne réelle Power BI.

Distinguer Forecast non réalisé, modifié, annulé, remplacé, facture ouverte et facture payée. Le montant seul n’est pas une preuve. Ambiguïté en revue ; absence de paiement jamais remplacée par zéro jour ou une date estimée.

Trois arrêtés exécutés ne signifient pas trois arrêtés évaluables. La maturité dépend des dates/horizons : un Forecast fin 2027 ne devient pas observable simplement 120 jours après octobre 2026. Rapporter par horizon les effectifs observables et appliquer les exigences approuvées sans les assouplir pour passer la recette.

## 11. Sous-tâches et prompts

Chaque tâche livre code, tests ciblés et preuve de recette. Cette numérotation ne remplace pas les tâches scientifiques T1–T16.

### INT01 — Contrats et parité

**Dépendance :** moteur/règles approuvés. Identifier point d’entrée, artefacts, variables, grain et scores. Livrer mapping BIOS/Python, schémas JSON/Zod/Python versionnés et tests.

**Recette :** aucune Date paid future requise, aucun seuil improvisé, abstentions définies.

**Prompt :** « Implémenter uniquement INT01 : auditer contrats et moteur BIOS/Python, figer les schémas et écrire les tests. Ne pas activer la page ni modifier les rapports statistiques. »

### INT02 — Extraction dédiée

**Dépendance :** INT01. Extraire réel/Forecast strict, compléter champs, contrôler limites et partitions, préserver MRR. Livrer extracteur, mapping et bilan de complétude.

**Recette :** extraction partielle refusée, sources hors périmètre exclues, inconnus en revue.

**Prompt :** « Implémenter uniquement INT02 : extraction Power BI complète pour la prédiction et mapping INT01, tests de complétude et non-régression. Ne pas générer de prédictions. »

### INT03 — Persistance

**Dépendance :** INT01–INT02. Migrations Drizzle, repository, archives privées, hashes, audit, droits et idempotence. Définir conservation/suppression autorisée.

**Recette :** refresh commun sans perte d’archive, second clic sans doublon, transactions testées.

**Prompt :** « Implémenter uniquement INT03 : stockage versionné sécurisé des runs/sources/événements/scénarios. Tester concurrence et isolation ; aucune migration distante sans autorisation de déploiement. »

### INT04 — Adaptateur du moteur

**Dépendance :** INT01 et artefact approuvé. Créer serving, charger vrai sélecteur/prétraitement, consolider factures et identités ; dépendances verrouillées et parité avec référence validée.

**Recette :** mêmes sorties sur mêmes entrées, aucune substitution silencieuse par la démonstration.

**Prompt :** « Implémenter uniquement INT04 : adaptateur du moteur approuvé sans réglage ni réentraînement. Tester parité, absence de fuite, déduplication et invariance scénario. »

### INT05 — Jobs et API

**Dépendance :** INT03–INT04. File persistante, worker séparé, états, timeouts/reprises bornées, annulation, routes sécurisées et limites d’entrée.

**Recette :** 202 rapide, refresh sans recalcul, viewer sans lancement, panne explicite.

**Prompt :** « Implémenter uniquement INT05 : jobs asynchrones et API sécurisées avec progression réelle. Ne pas exécuter un venv Windows dans la fonction Vercel. »

### INT06 — Workspace BIOS

**Dépendance :** INT05. Remplacer ComingSoon sous feature flag, réutiliser shell/PageHeader/UI, traductions FR/EN, mois dynamique et états chargement/erreur.

**Recette :** clair/sombre, clavier et responsive ; lancement explicite ; statut live différé.

**Prompt :** « Implémenter uniquement INT06 : page /prediction conforme aux composants et tokens BIOS avec source/clôture/lancement explicite. Ne pas activer le menu avant recette. »

### INT07 — Résultats et filtres

**Dépendance :** INT06 et INT01. Tableau paginé, filtres en ligne, détail méthode/confiance/support/revue. Synthèses par événement ; montants séparés par scénario/devise.

**Recette :** filtres sans changement de modèle ; date commune aux scénarios.

**Prompt :** « Implémenter uniquement INT07 : consultation explicable de Date payment expected et filtres paginés, sans confusion avec Date paid. »

### INT08 — Validation et export

**Dépendance :** INT07. Décision auditée, correction séparée si autorisée ; export ExcelJS avec Résultats/Exceptions/Traçabilité. Vérifier droits, dates/nulls et textes interprétables comme formules.

**Recette :** originaux immuables ; source et estimation distinctes ; aucune écriture de Date paid.

**Prompt :** « Implémenter uniquement INT08 : validation humaine et export traçable via les outils BIOS existants. Préserver sources, dates réelles et prédictions originales. »

### INT09 — Rapprochement T15

**Dépendance :** INT03, INT08 et protocole approuvé. Observations ultérieures, preuves de correspondance, maturité/signatures ; registres harmonisés sans écrasement.

**Recette :** replays exclus des preuves prospectives ; Forecast non réalisé distinct d’un impayé réel ; aucun paiement inventé.

**Prompt :** « Implémenter uniquement INT09 : suivi prospectif des runs et rapprochements traçables, sans modifier les prédictions gelées ni inventer les paiements manquants. »

### INT10 — Recette et activation

**Dépendance :** INT01–INT09 et preuves réelles des validations supposées. Recette sur snapshot figé, performance/droits/non-régression, worker indépendant, stockage privé et secrets ; rapport signé et retour arrière.

**Recette :** critères section 12 satisfaits ; feature flag puis statut live dans le registre ; désactivation possible sans effacer les archives.

**Prompt :** « Implémenter uniquement INT10 : exécuter la recette technique/métier et préparer l’activation. Aucun déploiement sans autorisation et aucune hypothèse présentée comme validation réelle. »

## 12. Tests et acceptation

Tests nécessaires : contrat/version ; statuts vides et dates invalides ; périmètre strict ; grain facture ; identité stable ; ordre de lignes ; variations de montant/scénario sans variation de date ; fuite temporelle ; parité moteur/service ; droits viewer/editor/admin et accès à un autre run/périmètre ; double clic ; panne/reprise ; extraction partielle ; export ; non-régression MRR/Facturation/Cut-off/Retards.

Modifier uniquement les paiements postérieurs à l’arrêté ne doit pas modifier les variables ni prédictions gelées. Couverture = événements estimés / événements éligibles ; afficher effectifs et motifs d’abstention. Comparer les méthodes sur la même population observable avec censures et horizons documentés.

Les fixtures synthétiques sont permises seulement dans les tests, identifiées comme telles, jamais dans les métriques ou sorties métier présentées comme réelles.

À la racine BIOS, avec dépendances installées selon lockfile :

```powershell
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

Dans le module Python avec son environnement verrouillé :

```powershell
python -m pytest -q
```

Si le dossier temporaire Windows est inaccessible, choisir un --basetemp autorisé et propre à la recette ; ne pas masquer les vrais échecs. Tester d’abord les migrations sur base de recette. Le build Vercel lance scripts/migrate.mjs : contrôler le plan SQL avant déploiement.

**Ces commandes sont à exécuter pendant l’implémentation. Elles ne sont pas présentées comme déjà réussies pour une intégration encore absente.**

### Critères de livraison

1. Vrai adaptateur approuvé, sans remplacement silencieux par une baseline de démonstration.
2. Sources complètes, gelées, versionnées et reproductibles ; historique/Forecast séparés.
3. Une seule date prévue par événement, partagée entre scénarios.
4. Date paid reste une observation réelle uniquement.
5. Interface BIOS accessible/traduite, thèmes et droits respectés.
6. Recette extraction -> gel -> calcul -> stockage -> UI -> export -> suivi réussie.
7. Preuves réelles des validations statistiques/métier supposées au départ.
8. Worker et archives fonctionnels dans l’infrastructure cible sans chemin Windows en cloud.
9. Revues et indisponibilités visibles, compteurs corrects, aucune donnée inventée.
10. Retour arrière sans perte d’audits ni d’archives.

## 13. Configuration et exploitation

Réutiliser TENANT_ID, CLIENT_ID, CLIENT_SECRET, POWERBI_WORKSPACE_ID et POWERBI_DATASET_ID via lib/server/env.ts. Aucun secret dans frontend, exports ou manifests publics.

Nouvelles variables **proposées à implémenter** : PAYMENT_PREDICTION_ENABLED, PAYMENT_PREDICTION_MODEL_VERSION, PAYMENT_PREDICTION_RULES_VERSION et, seulement si HTTP retenu, PAYMENT_PREDICTION_SERVICE_URL/PAYMENT_PREDICTION_SERVICE_TOKEN. Aucune n’est présumée déjà fonctionnelle. Documenter .env.example sans secrets ; aucun préfixe NEXT_PUBLIC_ pour les secrets.

Fixer explicitement le fuseau métier de l’arrêté ; ne pas reprendre celui du développeur implicitement. Dates calendaires ISO et traces UTC.

Vérifier .gitignore, .vercelignore et les contextes de build. Le dossier Forecast copié contient résultats et caches temporaires. .vercelignore exclut explicitement legacy/, analyses/ et .pglite/, pas le module Forecast. Ne pas livrer les données clients, caches, venv et modèles de recherche dans le paquet frontend. Le worker reçoit seulement les éléments nécessaires approuvés.

Surveiller durées, erreurs, couverture, abstentions, changements de schéma et dérive par profil/client. Une nouvelle version revient à un cycle de validation distinct. Logs sans secrets ni données personnelles superflues.

## 14. Références locales examinées

- AGENTS.md, package.json, vercel.json, .vercelignore.
- src/app/(app)/prediction/page.tsx, src/app/(app)/layout.tsx, src/app/globals.css.
- src/modules/registry.ts, src/components/shell/app-sidebar.tsx.
- src/modules/billing/workspace.tsx, src/modules/billing/ui/step-settings.tsx.
- src/components/shared/fact-revenue-refresh-button.tsx.
- src/lib/server/session.ts, src/lib/server/env.ts, src/lib/core/roles.ts.
- src/lib/db/schema/shared.ts, src/lib/contracts/fact-revenue.ts.
- src/lib/integrations/powerbi/fact-revenue.ts, fact-forecast.ts, fact-forecast-parse.ts.
- src/app/api/powerbi/refresh/route.ts.
- analyses/Forecast_delai_reglement/opencell_integration/app.py et prediction_adapter.py.
- analyses/Forecast_delai_reglement/scripts/prepare_first_prospective_closure.py et validate_t15_prospective_closures.py.

**Conclusion :** frontend BIOS natif, orchestration serveur sécurisée et moteur Python séparé avec contrat versionné. Ce guide prépare les travaux ; il ne certifie ni performance nouvelle ni déploiement.

## Avancement INT01 — 26/10/2026

INT01 est implémentée et validée au niveau des contrats : schémas Zod/JSON/Python, matrice de correspondance et corpus de tests commun. Rapport : [INT01_CONTRATS_BIOS_PYTHON.md](INT01_CONTRATS_BIOS_PYTHON.md).

La validation porte sur le contrat d’échange, pas sur l’approbation du modèle. Aucune activation de /prediction ni publication. INT02 et les autres sous-tâches restent à exécuter séparément.

## Avancement INT02 — 26/10/2026

Extraction Power BI dédiée et mapping INT01 implémentés. Extraction réelle vérifiée en lecture seule : 186 152 lignes historiques et 40 560 lignes Forecast, conformes aux effectifs attendus. Rapport et limites : [INT02_EXTRACTION_MAPPING.md](INT02_EXTRACTION_MAPPING.md) ; diagnostic : [INT02_EXTRACTION_LIVE.json](INT02_EXTRACTION_LIVE.json).

Les archives durables relèvent d’INT03. Aucun modèle appelé, aucune prédiction ni activation du module.

## Avancement INT03 — 26/10/2026

Persistance transactionnelle, archives privées chiffrées et idempotence implémentées. Migration testée sur des bases locales, doubles soumissions/concurrence/rollback et réouverture d’archives contrôlés. Rapport : [INT03_PERSISTANCE_ARCHIVES_IDEMPOTENCE.md](INT03_PERSISTANCE_ARCHIVES_IDEMPOTENCE.md).

Aucune migration distante, prédiction ou activation. Le périmètre serveur, les clés et la politique opérationnelle de conservation seront à configurer avant usage réel.

## Avancement INT04 — 26/10/2026

Adaptateur natif médiane/Cox/RSF, construction des variables as-of, manifeste épinglé, contrôles d'intégrité et parité implémentés. Recette technique : 30 tests INT04 synthétiques ; suite Python complète 295 tests ; régression ciblée BIOS 201 tests et typage strict réussis.

L'utilisateur demande de poursuivre l'implémentation en attendant l'approbation de l'encadreur. Aucun artefact réel approuvé n'est présumé : la parité réelle et l'autorisation de chargement restent en attente du manifeste et des preuves. Aucune activation, publication ou nouvelle prédiction réelle. Voir [INT04_ADAPTATEUR_MOTEUR.md](INT04_ADAPTATEUR_MOTEUR.md) et [INT04_CONTROLES.json](INT04_CONTROLES.json).

## Avancement INT05 — 26/10/2026

File persistante, routes sécurisées de lancement/consultation/annulation, worker séparé, baux renouvelés, reprises bornées/différées, archivage réutilisable et résultats immuables implémentés. Transport stdin Node/Python corrigé et précontrôle INT04 obligatoire avant extraction. La clôture et les versions sont contrôlées ; le GET ne recalcule rien et un lecteur ne lance pas de job.

Recette : 244 tests ciblés, 747 tests applicatifs dans la régression large (une suite MRR ignorée faute de classeurs), 295 tests Python, typage strict ciblé et Biome réussis. Détails : [INT05_JOBS_API.md](INT05_JOBS_API.md).

Aucune activation, publication, extraction réelle ou migration distante. L'approbation et la parité réelle INT04 restent en attente. Le circuit réel exige un PostgreSQL partagé et un worker supervisé ; PGlite local ne se partage pas entre processus. Les travaux UI INT06 restent distincts.

## Avancement INT06 — 26/10/2026

Workspace BIOS implémenté : source/clôture, lancement explicite préparé mais bloqué, consultation d'un job, suivi GET sans recalcul, erreurs/annulation, traductions FR/EN, thèmes et disposition mobile. Le flag de présentation reste false par défaut, ComingSoon et le menu soon sont conservés.

Recette : 37 tests INT06, 231 tests ciblés et 787 tests applicatifs réussis (une suite MRR ignorée faute de classeurs), typage strict ciblé et Biome conformes. Prévisualisation navigateur locale synthétique vérifiée en clair/sombre, anglais et mobile, sans backend réel. Rapport et captures : [INT06_INTERFACE_BIOS.md](INT06_INTERFACE_BIOS.md).

Les blocages INT04/INT05 ne sont pas levés : aucun lancement autorisé par le garde serveur actuel, aucune publication ou prédiction réelle. La recette du moteur/worker cible reste nécessaire avant toute activation ; INT07/INT08 restent séparées.

## Avancement INT07 et correction INT06 — 26/10/2026

Résultats explicables, recherche globale, filtres Tous/BC/SF, statut/méthode, synthèses par événements et montants par scénario/devise, pagination serveur et détails par ligne implémentés. Contrôle d'invariance entre scénarios avant filtrage, lecture privée en périmètre et absence de Date paid. Les filtres de consultation sont ajoutés au workspace INT06 avec le style BIOS.

Recette : 40 nouveaux tests ; 271 tests ciblés finaux ; 827 tests applicatifs larges réussis et une suite MRR ignorée faute de classeurs. Typage strict ciblé et Biome réussis ; prévisualisation navigateur synthétique vérifiée. Rapport et limites d'exécution : [INT07_RESULTATS_FILTRES.md](INT07_RESULTATS_FILTRES.md).

Aucune activation, publication, extraction réelle ou prédiction réelle. Les preuves INT04 et la recette worker/PostgreSQL cible INT05 restent attendues. INT08 n'est pas exécutée.

## Avancement INT08 — 26/10/2026

Revue humaine PENDING/APPROVED/REJECTED, décisions append-only motivées et auditables, empreinte du rapport entier, détection de révision périmée et idempotence implémentées. La revue reste distincte de l'approbation du moteur et de toute publication. Aucune correction des prédictions originales ou de Date paid.

Export ExcelJS privé en brouillon : Résultats/Exceptions/Traçabilité, toutes les lignes filtrées dans des limites explicites sans troncature, dates/nulls distincts, textes neutralisés, précision monétaire préservée, fichier exact chiffré et archivé avec audit transactionnel et SHA-256.

Recette finale : **38 nouveaux tests INT08 ; 309 tests ciblés ; 865 tests applicatifs réussis**, une suite MRR ignorée faute de classeurs. Typage strict ciblé, Biome (17 fichiers) et contrôle Drizzle réussis. Migration testée localement, revue navigateur synthétique éditeur/lecteur vérifiée. Rapport, architecture et limites : [INT08_VALIDATION_EXPORT.md](INT08_VALIDATION_EXPORT.md), reçu [INT08_CONTROLES.json](INT08_CONTROLES.json).

Aucune activation, migration distante, publication ou prédiction réelle. Les preuves du moteur INT04 et la recette PostgreSQL/worker cible INT05 restent attendues ; une décision humaine APPROVED ne les lève pas. INT09 n'est pas exécutée.

## Avancement INT09 — 26/10/2026

Suivi prospectif T15 implémenté : registre privé immuable, exclusion des replays, rapprochement avec l'historique Power BI archivé ultérieur par référence stable ou association motivée, observations séparées des prédictions et des sources, maturité par événement/horizon, métriques conditionnelles et attestations techniques/métier distinctes. Les trois mois doivent être consécutifs et compatibles en protocole, empreinte de manifeste et versions. Aucun statut de fiabilité/publication n'est activé automatiquement.

La persistance, les archives chiffrées et l'audit sont transactionnels ; idempotence par requête/contenu, ordre des révisions et protections locales/migrées sont contrôlés. Interface BIOS FR/EN avec synthèse, blocages repliables, pagination et dates estimées/réelles distinctes. Aucune saisie de Date paid par HTTP et aucun appel à l'API Pennylane.

Recette finale : **47 nouveaux tests INT09 ; 356 tests ciblés ; 912 tests applicatifs réussis**, 90 suites réussies et une suite MRR ignorée faute de classeurs. Typage strict ciblé, Biome (21 fichiers) et Drizzle conformes. Migrations testées localement et recette navigateur synthétique réalisée. Rapport et contrôles : [INT09_RAPPROCHEMENT_T15.md](INT09_RAPPROCHEMENT_T15.md), [INT09_CONTROLES.json](INT09_CONTROLES.json).

Aucune extraction, prédiction ou observation métier réelle, aucune activation, migration distante ou publication effectuée. Les fixtures de trois clôtures et leurs dates simulées ne valent pas preuve réelle. Le protocole approuvé, les gels contemporains, les observations matures, les attestations humaines et les validations INT04/INT05 restent à fournir/vérifier. INT10 n'est pas exécutée.

## Avancement INT10 — 27/10/2026

Contrôleur de readiness INT10 implémenté en lecture seule. Il agrège les preuves INT04/INT05/INT09, la recette applicative et le plan opérationnel, mais conserve `canLaunch=false`, `moduleActivated=false` et `publicationAuthorized=false`. Les blocages actuels restent : manifeste/parité INT04, infrastructure INT05, protocole et clôtures T15 réelles INT09, puis recette E2E et autorisations humaines. Rapport : [INT10_RECETTE_READINESS.md](INT10_RECETTE_READINESS.md).

## Correction des tests INT03/INT05 — 27/10/2026

Les tests de durabilité utilisent désormais `PREDICTION_TEST_TEMP_ROOT` pour placer les bases PGlite synthétiques dans un répertoire de recette autorisé, au lieu de `.tmp` dans le dépôt ou du répertoire AppData sandbox. La régression complète finale passe avec 916 tests réussis ; aucun flag d’activation ou publication n’a été modifié.

## Activation du menu — 27/10/2026

Le module Prediction est désormais visible dans le registre de navigation (`status: live`). Cette activation concerne uniquement le menu : `PAYMENT_PREDICTION_WORKSPACE_ENABLED=false` maintient la page en présentation contrôlée et `PAYMENT_PREDICTION_ENABLED=false` maintient le backend, les jobs et la publication désactivés.

## Décision d’intégration pilote — références INT04/INT05

Les références textuelles d’approbation INT04 et INT05 ne sont pas des prérequis bloquants pour le pilote validé par l’encadreur. Le backend peut exécuter le bundle épinglé en mode PAYMENT_PREDICTION_PILOT_MODE=true; les contrôles d’intégrité (hash du manifeste, hash du bundle, parité et invariance des scénarios) restent actifs. La publication externe reste toujours interdite (publicationAuthorized=false). Les références peuvent être ajoutées ultérieurement à des fins de traçabilité.

