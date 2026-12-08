# Tests et validation

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 7 du guide d'exécution

## Sommaire

- [1. Objet](#1-objet)
- [2. Cadre de test](#2-cadre-de-test)
- [3. Configuration Vitest](#3-configuration-vitest)
- [4. Commande exacte](#4-commande-exacte)
- [5. Inventaire des tests](#5-inventaire-des-tests)
- [6. Tests unitaires et logiques](#6-tests-unitaires-et-logiques)
- [7. Tests d'intégration](#7-tests-dintégration)
- [8. Tests fonctionnels/UI](#8-tests-fonctionnelsui)
- [9. Résultats réellement exécutés](#9-résultats-réellement-exécutés)
- [10. CI](#10-ci)
- [11. Migration](#11-migration)
- [12. Tests absents ou incomplets](#12-tests-absents-ou-incomplets)
- [13. Anomalies observables](#13-anomalies-observables)
- [14. Procédure de validation recommandée](#14-procédure-de-validation-recommandée)
- [15. Contrôles de complétude](#15-contrôles-de-complétude)
- [Historique](#historique)

## 1. Objet

Ce document inventorie les outils de test présents, les commandes exactes,
les types de tests identifiés et les résultats réellement observés.

Aucun résultat n'est déclaré réussi sans exécution locale observée.

## 2. Cadre de test

Outils principaux :

- Vitest 5.0.4 ;
- plugin React Vite 6.1.2 ;
- vite-tsconfig-paths ;
- PGlite 0.5.9 ;
- Biome 2.4.2 ;
- Next.js typegen et TypeScript ;
- GitHub Actions sur Node.js 22.

Source : `package.json`, `vitest.config.mts`.

## 3. Configuration Vitest

Configuration confirmée :

- environnement Node ;
- fichiers inclus : `src/**/*.test.ts`, `src/**/*.test.tsx` ;
- setup `./vitest.setup.ts` ;
- setup : neutralisation du module `server-only` hors bundle React Server ;
- timeout test : 30 secondes ;
- timeout hook : 60 secondes ;
- parallélisation désactivée ;
- un seul worker ;
- `PGLITE_MEMORY=1`.

Source : `vitest.config.mts`.

## 4. Commande exacte

```powershell
pnpm test
```

Cette commande correspond à :

```text
vitest run
```

dans `package.json`.

Autres contrôles de la CI :

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## 5. Inventaire des tests

Le dépôt contient **109 fichiers de test** sous `src/` au moment de l'audit.

Répartition approximative observée :

| Domaine | Nombre/fichiers représentatifs |
| --- | --- |
| MRR | 29 fichiers |
| Prédiction | 36 fichiers |
| Clients | 5 fichiers principaux |
| Cut-off | 10 fichiers |
| Billing | 9 fichiers |
| Retards | 4 fichiers |
| Intégrations/lib | 15 fichiers |
| I18n/serveur | 2 fichiers |

Ces dénombrements viennent d'un inventaire de fichiers, pas d'une exécution.

## 6. Tests unitaires et logiques

Exemples confirmés :

- MRR : mouvements, codes DAX, horizons, PS, mouvements et révisions ;
- facturation : lecteurs Excel, scénarios, moteur de prévision, références ;
- cut-off : PCA, FAE, AAE, journal, validation et équilibre ;
- retards : règles, synchronisation, états et validation ;
- prédiction : contrats, calcul, archive, jobs, worker, revue et T15 ;
- base : migrations PGlite ;
- intégrations : Pennylane, Power BI, Microsoft ;
- accès : rôles et résolution ;
- i18n : cohérence français/anglais.

## 7. Tests d'intégration

Tests confirmés dans les fichiers suivants :

- API prédiction ;
- routes T15 ;
- synchronisation Pennylane ;
- extraction PCA ;
- API Power BI ;
- actualisation Power BI ;
- repositories avec PGlite ;
- migrations avec PGlite.

Ils restent des tests automatisés existants ; leur réussite n'est pas déclarée sans exécution.

## 8. Tests fonctionnels/UI

Présents :

- workspace prédiction ;
- pages prédiction ;
- tableaux de résultats ;
- panneaux de revue/export ;
- panneau T15 ;
- workspace MRR ;
- composants facturation/clients.

Ces tests utilisent React/Vitest.
Aucune ouverture navigateur réelle n'a été exécutée dans l'audit.

## 9. Résultats réellement exécutés

Aucune commande de test n'a été exécutée dans le worktree d'audit.

Par conséquent :

- aucun nombre de tests réussis ;
- aucun nombre d'échecs ;
- aucune couverture ;
- aucune durée ;
- aucune commande build réussie ;
- aucune validation de migration exécutée.

Ne pas interpréter la présence de tests comme une preuve d'exécution passée.

## 10. CI

Le workflow `.github/workflows/validate.yml` exécute :

1. `pnpm install --frozen-lockfile` ;
2. `pnpm lint` ;
3. `pnpm typecheck` ;
4. `pnpm test` ;
5. `pnpm build`.

Le workflow est déclenché sur PR et sur certaines branches.

Cela confirme la présence d'un pipeline, pas son dernier résultat dans le dépôt.

## 11. Migration

Il existe 24 migrations SQL sous `drizzle/`.

Une migration locale PGlite est testée par `src/lib/db/migration.test.ts`.

Aucune migration n'a été appliquée dans la base du worktree.

## 12. Tests absents ou incomplets

Sans lancement réel, les éléments suivants ne sont pas vérifiés :

- connexion Microsoft Entra ;
- accès utilisateur réel ;
- écriture Pennylane ;
- lecture Pennylane sur tenant réel ;
- actualisation Power BI ;
- export Power BI ;
- migration Neon ;
- sauvegarde/restauration ;
- interface navigateur ;
- captures d'écran ;
- worker prédictif ;
- moteur Python approuvé ;
- réseau Vercel.

## 13. Anomalies observables

Anomalies de type documentaire/configuration :

- `README.md` du dépôt est seulement « read me » ;
- au moment de la sous-tâche 7, `node_modules`, `.next` et `.pglite` étaient absents ; au contrôle
  final du 7 décembre 2026, `node_modules` et `.next` sont présents, tandis que `.pglite` reste absent ;
- aucun résultat de test n'est conservé dans la documentation actuelle ;
- aucune capture ni procédure de recette navigateur n'est livrée ;
- les travaux Python sont séparés de la suite Next.js.

Anomalies potentiellement à confirmer :

- taux FAE saisi différent du référentiel : comportement avertissement dans le code ;
- ancien modèle SharePoint des retards marqué déprécié ;
- prédiction avec route rapide active malgré le backend durable gardé ;
- Graph transport sans appel actif identifié.

## 14. Procédure de validation recommandée

Dans un environnement disposant des dépendances :

```powershell
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Puis vérifier manuellement :

1. connexion Entra ;
2. rôles viewer/editor/admin ;
3. MRR et export ;
4. facturation ;
5. cut-off ;
6. retards ;
7. clients ;
8. Sources de données ;
9. prédiction rapide ;
10. intégrations externes autorisées.

Les opérations d'écriture doivent rester bloquées jusqu'à validation métier.

## 15. Contrôles de complétude

| Attendu | Résultat |
| --- | --- |
| Framework présent | Vitest, React plugin, PGlite |
| Commandes exactes | Dans `package.json` et CI |
| Inventaire | 109 fichiers de test recensés |
| Unitaires/intégration | Domaines identifiés |
| Fonctionnels/UI | Fichiers UI identifiés |
| Résultats | Aucun exécuté dans l'audit |
| Couverture | Non mesurée |
| CI | Workflow identifié |
| Lacunes | Services externes, migrations, interface |
| Anomalies | Documentation, configuration et gardes relevés |

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Inventaire des tests et résultats vérifiables de la sous-tâche 7. |
