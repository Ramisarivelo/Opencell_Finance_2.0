# Audit général et cartographie du projet

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date de l'audit :** 7 décembre 2026  
**Périmètre :** dépôt Git attaché au worktree courant  
**Statut documentaire :** sous-tâche 1 uniquement

## Sommaire

- [1. Objet et périmètre](#1-objet-et-périmètre)
- [2. Méthode d'analyse](#2-méthode-danalyse)
- [3. Arborescence commentée](#3-arborescence-commentée)
- [4. Technologies et dépendances](#4-technologies-et-dépendances)
- [5. Points d'entrée et commandes](#5-points-dentrée-et-commandes)
- [6. Modules et composants](#6-modules-et-composants)
- [7. Configuration et déploiement](#7-configuration-et-déploiement)
- [8. Authentification, données et intégrations observées](#8-authentification-données-et-intégrations-observées)
- [9. Tests et documentation existants](#9-tests-et-documentation-existants)
- [10. Premières observations](#10-premières-observations)
- [11. Éléments à approfondir](#11-éléments-à-approfondir)
- [12. Limites de l'audit](#12-limites-de-laudit)
- [13. Sources principales examinées](#13-sources-principales-examinées)
- [14. Contrôles effectués](#14-contrôles-effectués)
- [Historique](#historique)

## 1. Objet et périmètre

L'audit vise à établir une cartographie factuelle du dépôt avant toute analyse détaillée.
Il couvre l'application Next.js active, ses modules, ses intégrations, ses schémas de données,
les scripts d'exploitation, les tests, les dossiers historiques et la documentation existante.

L'application est principalement Web, écrite en TypeScript/TSX, avec une base PostgreSQL Neon
en production ou PGlite en développement. Un ensemble Python distinct existe pour les analyses
de prédiction et pour l'application Streamlit historique.

## 2. Méthode d'analyse

L'analyse a été réalisée par :

- examen de l'arborescence de premier niveau ;
- examen des fichiers de dépendances, scripts et configuration ;
- lecture des points d'entrée Next.js, du registre des modules, de l'authentification et de la base ;
- inventaire des pages, routes API, schémas Drizzle, modules et tests ;
- lecture des documents techniques existants et des README principaux ;
- contrôles Git ciblés sur les fichiers présents et les changements du worktree.

Les répertoires `.git`, les dépendances installées et les sorties de build n'ont pas été utilisés
comme sources fonctionnelles. Au moment de la sous-tâche 1, `.git` était présent, mais `node_modules`,
`.next` et `.pglite` étaient absents. Leur état a évolué depuis, comme le précise le rapport d'audit
final. Les données, notebooks et sorties volumineuses n'ont pas été traités comme preuve d'exécution.

## 3. Arborescence commentée

| Zone | Rôle confirmé |
| --- | --- |
| `src/app/` | Application Next.js : pages, layout, connexion, routes API et styles globaux. |
| `src/modules/` | Domaines métier : administration, facturation, clients, cut-off, données, MRR, retards et prédiction. |
| `src/components/` | Cadre applicatif, composants partagés et primitives d'interface. |
| `src/lib/` | Services transverses : types, formats, base de données, intégrations, authentification et utilitaires. |
| `src/i18n/` | Internationalisation français/anglais avec Next Intl. |
| `drizzle/` | Migrations PostgreSQL versionnées et snapshots Drizzle. |
| `scripts/` | Migration, alimentation locale, diagnostics, export de contrats et worker de prédiction. |
| `docs/` | Documentation technique fonctionnelle existante : intégrations, modules, données et recettes. |
| `Documentation/` | Emplacement des livrables demandé par la mission ; Git traite actuellement ce nom avec la casse visible. |
| `documentation/` | Chemin documentaire demandé à la mission ; sur ce système Windows, il désigne le même emplacement insensible à la casse que `Documentation/`. |
| `legacy/` | Ancienne application Python/Streamlit conservée comme référence fonctionnelle archivée. |
| `analyses/` | Travaux Data Science Python, notebooks, jeux de données et modèles expérimentaux. |
| `contracts/` | Contrats JSON de prédiction de paiement. |
| `.github/workflows/` | Validation CI et déploiement production Vercel. |

### 3.1 Volumes observés

- 365 fichiers `.ts` dans `src/`;
- 123 fichiers `.tsx` dans `src/`;
- 109 fichiers `*.test.ts` ou `*.test.tsx` sous `src/`;
- 24 migrations SQL dans `drizzle/`;
- 432 fichiers Python recensés sous `legacy/` et `analyses/`;
- 44 fichiers Markdown recensés dans le dépôt au moment de l'audit ;
- aucune dépendance installée, sortie `.next` ou base locale `.pglite` dans le worktree.

Ces dénombrements sont des observations de l'arborescence, pas des mesures de couverture de tests.

## 4. Technologies et dépendances

### 4.1 Application Web

- **Next.js 16.4.0** avec React 19.3.0 et React DOM 19.3.0 ;
- **TypeScript 5** en mode strict ;
- **Tailwind CSS 4** et styles CSS globaux ;
- **Base UI**, composants inspirés de shadcn, et Lucide React ;
- **Recharts** pour les représentations graphiques ;
- **Next Intl 4** pour les messages français/anglais ;
- **Next Auth v5 beta** pour Microsoft Entra ID ;
- **Auth.js / next-auth 5.0.0-beta.32** ;
- **Drizzle ORM 0.45.4**, Drizzle Kit 0.31.11 ;
- **Neon serverless 1.2.0** et PGlite 0.5.9 ;
- **ExcelJS 4** pour les échanges Excel ;
- **Decimal.js 10** pour les calculs décimaux ;
- **Zod 4** pour les validations de données ;
- **Vitest 5**, plugin React Vite 6 et Vite TypeScript paths ;
- **Biome 2.4.2** pour le formatage et le lint ;
- **pnpm 12.11.2**, déclaré comme gestionnaire de paquets.

Les versions exactes proviennent de `package.json` et du verrou pnpm
`pnpm-lock.yaml`. Le framework Next.js possède des règles spécifiques à sa version ;
les instructions du dépôt demandent de consulter `node_modules/next/dist/docs/` avant
les API Next.js, même si les dépendances ne sont pas installées dans ce worktree.

### 4.2 Données Science et application historique

- `analyses/Forecast_delai_reglement/pyproject.toml` déclare Python >= 3.11 ;
- ce sous-projet prévoit pandas, NumPy, openpyxl, Parquet, SciPy, statsmodels,
  scikit-learn, lifelines, JupyterLab et pytest ;
- le README du sous-projet indique un usage testé avec Python 3.12.7 ;
- `legacy/` contient une application Streamlit historique. `legacy/README.md` décrit
  Python 3.13 comme environnement recommandé pour cette copie ;
- les dépendances Python legacy sont décrites par `legacy/requirements.txt`,
  `legacy/requirements-dev.txt` et les fichiers du dossier `analyses/`.

**Confirmé dans le code :** `legacy/` reste une archive de référence et n'est pas la
documentation de l'application Next.js active. Son README ancien ne remplace pas
l'analyse des fichiers TypeScript actuels.

## 5. Points d'entrée et commandes

### 5.1 Application Web

Les commandes confirmées dans `package.json` sont :

| Commande | Effet déclaré |
| --- | --- |
| `pnpm dev` | Lance le serveur Next.js en développement. |
| `pnpm build` | Construit l'application avec Next.js. |
| `pnpm start` | Lance l'application construite. |
| `pnpm lint` | Exécute les contrôles Biome. |
| `pnpm format` | Applique les corrections Biome. |
| `pnpm typecheck` | Génère les types Next.js puis exécute `tsc --noEmit`. |
| `pnpm test` | Exécute Vitest en mode run avec PGlite mémoire. |
| `pnpm db:generate` | Génère les migrations Drizzle. |
| `pnpm db:migrate` | Applique les migrations Drizzle. |
| `pnpm db:studio` | Ouvre Drizzle Studio. |
| `pnpm diagnose:fact-revenue` | Lance le diagnostic Fact_Revenue. |
| `pnpm seed:versions` | Lance l'alimentation locale des versions. |
| `pnpm prediction:worker` | Lance le worker de prédiction. |

Les scripts utiles sont définis dans `scripts/`, dont `migrate.mjs`, `prediction-worker.ts`
et les scripts d'alimentation/diagnostic.

### 5.2 Pages

Le layout principal se trouve dans `src/app/(app)/layout.tsx`. Il exige un utilisateur
et affiche une bannière lecture seule pour le rôle `viewer`.

Les pages observées sont :

- `/` : redirection vers `/facturation` ;
- `/login` : connexion Microsoft Entra ;
- `/mrr` : MRR ;
- `/facturation` : facturation prévisionnelle ;
- `/cut-off` : cut-off ;
- `/retards` : factures en retard ;
- `/prediction` : workspace de calcul de prédiction ;
- `/clients` : base clients ;
- `/donnees` : sources de données ;
- `/acces` : gestion des accès, réservée aux administrateurs.

La redirection de `/` et la liste de navigation sont confirmées respectivement par
`src/app/(app)/page.tsx` et `src/modules/registry.ts`.

### 5.3 Routes API

20 fichiers de route ont été recensés sous `src/app/api/`. Ils couvrent notamment :

- Auth.js ;
- cut-off PCA ;
- Fact_Revenue ;
- prévision MRR ;
- synchronisation des retards ;
- synchronisation des factures Pennylane ;
- exports et données Power BI ;
- calcul, exécution, résultats, revue, export et suivi T15 des prédictions.

Un processus planifié est configuré dans `vercel.json` : toutes les 15 minutes,
`/api/pennylane/invoices/sync`.

## 6. Modules et composants

Le registre central `src/modules/registry.ts` définit toutes les sections et leurs liens.
Les modules principaux sont :

- **MRR** : workspace, versions, mouvements, scénarios, PS et graphiques ;
- **facturation** : exploration, lecture MRR, moteur de prévision, scénarios et publication ;
- **cut-off** : PCA, FAE, AAE et écrans de clôture ;
- **retards** : extraction, ajustements de dates attendues et historique ;
- **prédiction** : calcul, résultats, filtres, revue/export et suivi T15 ;
- **clients** : référentiel final/facturé, lignes, rapprochement, alias et import ;
- **données** : rafraîchissement et exports liés à Fact_Revenue/Power BI ;
- **administration** : gestion des utilisateurs et rôles.

Les composants shell (`src/components/shell/`) fournissent la barre latérale, la barre supérieure,
les cartes KPI, l'en-tête de page et les identités visuelles. Les primitives
`src/components/ui/` sont centralisées dans un jeu de composants commun.

Le répertoire `src/modules/donnees/` ne contient qu'un composant d'export Power BI ;
la page `/donnees` utilise vraisemblablement plusieurs fonctions de session et de données
directement dans son implémentation, ce qui doit être vérifié dans la sous-tâche d'architecture.

## 7. Configuration et déploiement

- `DATABASE_URL` active Neon ; sans cette variable, PGlite local reçoit le schéma ;
- en environnement Vercel, l'application refuse le démarrage sans `DATABASE_URL` ;
- les migrations sont appliquées uniquement par `scripts/migrate.mjs` avant le build,
  sauf en prévisualisation ;
- `vercel.json` déploie dans la région `fra1` ;
- `vercel.json` définit aussi le cron Pennylane toutes les 15 minutes ;
- le workflow GitHub `validate.yml` installe pnpm, puis exécute lint, typecheck, tests et build ;
- le workflow `deploy-prod.yml` utilise un build Vercel préconstruit, avec confirmation
  humaine et migration Neon ;
- `next.config.ts` limite les Server Actions à 4 Mo, externe notamment `exceljs` et PGlite,
  et configure les alias Next Intl ;
- `vitest.config.mts` utilise PGlite mémoire et exécute les tests avec un seul worker ;
- `drizzle.config.ts` utilise les migrations PostgreSQL et le jeu de schémas central.

Les variables d'environnement sont documentées sans valeur secrète dans `.env.example`.
Les catégories principales concernent la base, Auth.js/Entra, Power BI, Pennylane,
les archives de prédiction, le worker Python, le serving et le suivi T15.

## 8. Authentification, données et intégrations observées

- Microsoft Entra ID est le fournisseur SSO ; le tenant est vérifié côté callback ;
- une session JWT maximale de 12 heures est configurée ;
- les rôles sont `viewer`, `editor`, `admin` ; tout compte absent de la table ou non
  administrateur configuré reçoit `role = null` ;
- les administrateurs peuvent être définis par `ADMIN_EMAILS` ;
- les actions serveur utilisent `requireUser`, `requireEditor` ou `requireAdmin` ;
- la base contient des schémas pour l'accès, la facturation, les clients, le cut-off,
  le MRR, les retards, la prédiction, les uploads et les factures Pennylane ;
- les intégrations externes présentes sont Microsoft/Graph, Power BI et Pennylane ;
- le modèle privé de prédiction comporte une configuration d'activation multi-gardes
  et un worker séparé.

Ces mécanismes sont confirmés dans `src/auth.config.ts`, `src/lib/server/session.ts`,
`src/lib/server/access.ts`, `src/lib/server/env.ts` et `src/lib/db/schema/index.ts`.

## 9. Tests et documentation existants

### 9.1 Tests

Il existe 109 fichiers de test sous `src/`, principalement des tests Vitest adjacents
au code testé. Ils couvrent notamment les moteurs MRR/facturation/cut-off, les clients,
les intégrations Pennylane/Power BI, l'accès, les prédictions et les composants UI.

Aucun test n'a été exécuté pendant cette sous-tâche. Aucun résultat de test n'est donc
déclaré réussi. La stratégie ci-dessus est confirmée par `vitest.config.mts`,
`package.json` et les fichiers `*.test.ts`/`*.test.tsx`.

### 9.2 Documentation existante

Les principaux documents examinés sont :

- `README.md` : uniquement « read me » dans le worktree actuel ;
- `CLAUDE.md` : instructions d'architecture et conventions du projet ;
- `AGENTS.md` : règles spécifiques à Next.js et à l'organisation du dépôt ;
- `legacy/README.md` : documentation de l'application Streamlit historique ;
- `analyses/Forecast_delai_reglement/README.md` ;
- `docs/` : 30 documents environ sur les modules, intégrations, migrations et recettes ;
- `.env.example` : inventaire des variables ;
- `documentation/GUIDE_EXECUTION_DOCUMENTATION.md` : guide de mission consulté dans le dépôt
  d'origine ; absent du worktree isolé courant ;
- les migrations Drizzle et leurs snapshots comme documentation machine du schéma.

Le sous-dossier ciblé `documentation/documentation_technique/` n'existait pas avant
la création du présent livrable. Le guide d'exécution a été consulté depuis le dépôt
d'origine ; il n'a pas été copié dans le worktree isolé.

## 10. Premières observations

1. **Application active confirmée :** Next.js 16 + React 19. Le Streamlit est historique
   et doit rester dans la zone de référence archive.
2. **Architecture modulaire :** les domaines métier sont isolés sous `src/modules/`,
   avec des schémas Drizzle et des intégrations transverses.
3. **Double mode de données :** Neon/PostgreSQL en production et PGlite local.
4. **Accès centralisé :** le rôle est résolu depuis `app_user` ou `ADMIN_EMAILS`,
   puis contrôlé par des gardes serveur.
5. **Moteur de prédiction sous garde :** des flags de recette bloquent sa mise en
   production tant que les validations ne sont pas réalisées.
6. **Prévision MRR/facturation et cut-off sont parmi les modules les plus développés,
   confirmés par le nombre de fichiers et les tests adjacents.
7. **Documentation existante riche mais hétérogène :** plusieurs README/docs métier
   doivent être classés entre historique, référence active et spécification Data Science.

## 11. Éléments à approfondir

- confirmer dans la sous-tâche 2 les frontières entre `Server Components`,
  `Server Actions`, routes API et composants clients ;
- examiner les workflows réels de chaque module dans la sous-tâche 3 ;
- inventorier les formules et traitements importants dans la sous-tâche 4 ;
- établir le modèle Drizzle complet, les relations et les vues Power BI ;
- documenter tous les endpoints externes/internes et leurs gardes ;
- vérifier les mécanismes d'écriture Pennylane, SharePoint et Power BI ;
- déterminer quelles procédures de sauvegarde/restauration existent réellement ;
- distinguer les traitements prédictifs expérimentaux des fonctionnalités activées ;
- vérifier les captures d'écran après lancement contrôlé de l'application ;
- identifier les procédures opérationnelles absentes du dépôt.

## 12. Limites de l'audit

- Les dépendances applicatives ne sont pas installées dans le worktree (`node_modules`
  absent), donc aucun build, lancement ni test n'a été exécuté.
- Aucun navigateur ni interface déployée n'a été utilisé pendant cette sous-tâche.
- Aucun service externe n'a été interrogé : Neon, Vercel, Microsoft Entra, Microsoft
  Graph, Power BI, Pennylane et le service de prédiction.
- Les valeurs de secrets et les données de production n'ont pas été consultées.
- Les résultats des notebooks Python, les performances des modèles et les données
  privées ne sont pas traités comme une preuve d'exécution applicative.
- Les procédures de sauvegarde, restauration, exploitation et assistance ne sont
  pas vérifiables sans documentation technique complémentaire ou validation humaine.
- Les éléments « prévu », « expérimentaux » ou « non activé » doivent être confirmés
  dans les sous-tâches suivantes avant d'être présentés comme fonctionnalités.

## 13. Sources principales examinées

- `package.json`
- `pnpm-lock.yaml`
- `.env.example`
- `next.config.ts`
- `tsconfig.json`
- `vercel.json`
- `vitest.config.mts`
- `drizzle.config.ts`
- `biome.json`
- `.github/workflows/validate.yml`
- `.github/workflows/deploy-prod.yml`
- `AGENTS.md`
- `CLAUDE.md`
- `README.md`
- `legacy/README.md`
- `analyses/Forecast_delai_reglement/README.md`
- `analyses/Forecast_delai_reglement/pyproject.toml`
- `src/proxy.ts`
- `src/auth.ts`
- `src/auth.config.ts`
- `src/app/layout.tsx`
- `src/app/(app)/layout.tsx`
- `src/app/(app)/page.tsx`
- `src/modules/registry.ts`
- `src/lib/server/session.ts`
- `src/lib/server/access.ts`
- `src/lib/server/env.ts`
- `src/lib/db/index.ts`
- `src/lib/db/schema/index.ts`
- `src/lib/core/roles.ts`
- `scripts/migrate.mjs`
- `documentation/GUIDE_EXECUTION_DOCUMENTATION.md`

## 14. Contrôles effectués

- lecture intégrale du guide d'exécution ;
- inventaire des dossiers de premier niveau ;
- inventaire des pages et routes API ;
- inventaire des modules, schémas et scripts ;
- comptage des sources, tests, migrations et documents ;
- vérification des commandes déclarées dans `package.json` ;
- lecture des configurations Next.js, Vercel, Vitest, Drizzle, Biome et GitHub Actions ;
- vérification de l'état Git en début d'audit ;
- vérification de la présence ou absence des répertoires générés.

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Cartographie du dépôt et consolidation des constats de la sous-tâche 1. |
