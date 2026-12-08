# Documentation technique complète — Opencell Finance

**Version consolidée :** 1.0  
**Date :** 7 décembre 2026  
**Périmètre :** consolidation des documents techniques, du guide utilisateur, du rapport de cohérence et des sources Mermaid présents dans `documentation/`.

Ce document réunit les contenus détaillés des livrables existants sans remplacer leurs fichiers sources. Les liens internes à un chapitre pointent vers des ancres dédiées de cette version consolidée ; les références vers le code et les documents sources ont été recalculées depuis ce fichier. Les diagrammes Mermaid sont reproduits en annexe et restent éditables dans leurs fichiers `.mmd` d’origine.

Les constats décrivent les sources examinées et ne valent pas validation des environnements déployés. Les limites concernant l’interface, les tests, les services externes et la validation métier sont conservées.

## Sommaire

### Documents techniques
- [Audit général et cartographie du projet](#source-01-audit-general-projet-audit-général-et-cartographie-du-projet)
- [Présentation générale — Opencell Finance](#source-01-presentation-generale-présentation-générale-opencell-finance)
- [Analyse de l'architecture logicielle](#source-02-architecture-software-analyse-de-larchitecture-logicielle)
- [Analyse fonctionnelle et métier](#source-03-analyse-fonctionnelle-metier-analyse-fonctionnelle-et-métier)
- [Spécifications fonctionnelles techniques](#source-03-specifications-fonctionnelles-techniques-spécifications-fonctionnelles-techniques)
- [Analyse des algorithmes et traitements](#source-04-algorithmes-traitements-analyse-des-algorithmes-et-traitements)
- [Analyse des données, bases et intégrations](#source-05-modele-donnees-analyse-des-données-bases-et-intégrations)
- [Installation et configuration](#source-06-installation-configuration-installation-et-configuration)
- [Analyse des API et intégrations](#source-07-api-integrations-analyse-des-api-et-intégrations)
- [Sécurité et maintenance](#source-08-securite-maintenance-sécurité-et-maintenance)
- [Tests et validation](#source-09-tests-validation-tests-et-validation)
- [Audit qualité final et validation documentaire](#source-10-rapport-audit-documentation-audit-qualité-final-et-validation-documentaire)

### Guide et cohérence

- [Guide utilisateur complet — Opencell Finance](#source-guide-utilisateur-complet-guide-utilisateur-complet-opencell-finance)
- [Rapport de cohérence des diagrammes](#source-09-rapport-coherence-rapport-de-cohérence-des-diagrammes)

### Diagrammes Mermaid

**Architecture :**
- [01_context](#diagramme-01-context)
- [02_components](#diagramme-02-components)
- [03_deployment](#diagramme-03-deployment)
- [04_sequences](#diagramme-04-sequences)
- [05_sequence_prediction_durable](#diagramme-05-sequence-prediction-durable)
**Données :**
- [01_modele_conceptuel](#diagramme-01-modele-conceptuel)
- [02_flux_donnees](#diagramme-02-flux-donnees)
- [03_sync_pennylane](#diagramme-03-sync-pennylane)
- [04_modele_clients](#diagramme-04-modele-clients)
- [05_modele_revenus](#diagramme-05-modele-revenus)
- [06_modele_retards](#diagramme-06-modele-retards)
- [07_modele_pennylane](#diagramme-07-modele-pennylane)
- [08_modele_prediction](#diagramme-08-modele-prediction)


---

<a id="source-01-audit-general-projet-audit-général-et-cartographie-du-projet"></a>
## Audit général et cartographie du projet

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date de l'audit :** 7 décembre 2026  
**Périmètre :** dépôt Git attaché au worktree courant  
**Statut documentaire :** sous-tâche 1 uniquement

<a id="source-01-audit-general-projet-sommaire"></a>
### Sommaire

- [1. Objet et périmètre](#source-01-audit-general-projet-1-objet-et-périmètre)
- [2. Méthode d'analyse](#source-01-audit-general-projet-2-méthode-danalyse)
- [3. Arborescence commentée](#source-01-audit-general-projet-3-arborescence-commentée)
- [4. Technologies et dépendances](#source-01-audit-general-projet-4-technologies-et-dépendances)
- [5. Points d'entrée et commandes](#source-01-audit-general-projet-5-points-dentrée-et-commandes)
- [6. Modules et composants](#source-01-audit-general-projet-6-modules-et-composants)
- [7. Configuration et déploiement](#source-01-audit-general-projet-7-configuration-et-déploiement)
- [8. Authentification, données et intégrations observées](#source-01-audit-general-projet-8-authentification-données-et-intégrations-observées)
- [9. Tests et documentation existants](#source-01-audit-general-projet-9-tests-et-documentation-existants)
- [10. Premières observations](#source-01-audit-general-projet-10-premières-observations)
- [11. Éléments à approfondir](#source-01-audit-general-projet-11-éléments-à-approfondir)
- [12. Limites de l'audit](#source-01-audit-general-projet-12-limites-de-laudit)
- [13. Sources principales examinées](#source-01-audit-general-projet-13-sources-principales-examinées)
- [14. Contrôles effectués](#source-01-audit-general-projet-14-contrôles-effectués)
- [Historique](#source-01-audit-general-projet-historique)

<a id="source-01-audit-general-projet-1-objet-et-périmètre"></a>
### 1. Objet et périmètre

L'audit vise à établir une cartographie factuelle du dépôt avant toute analyse détaillée.
Il couvre l'application Next.js active, ses modules, ses intégrations, ses schémas de données,
les scripts d'exploitation, les tests, les dossiers historiques et la documentation existante.

L'application est principalement Web, écrite en TypeScript/TSX, avec une base PostgreSQL Neon
en production ou PGlite en développement. Un ensemble Python distinct existe pour les analyses
de prédiction et pour l'application Streamlit historique.

<a id="source-01-audit-general-projet-2-méthode-danalyse"></a>
### 2. Méthode d'analyse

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

<a id="source-01-audit-general-projet-3-arborescence-commentée"></a>
### 3. Arborescence commentée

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

<a id="source-01-audit-general-projet-31-volumes-observés"></a>
#### 3.1 Volumes observés

- 365 fichiers `.ts` dans `src/`;
- 123 fichiers `.tsx` dans `src/`;
- 109 fichiers `*.test.ts` ou `*.test.tsx` sous `src/`;
- 24 migrations SQL dans `drizzle/`;
- 432 fichiers Python recensés sous `legacy/` et `analyses/`;
- 44 fichiers Markdown recensés dans le dépôt au moment de l'audit ;
- aucune dépendance installée, sortie `.next` ou base locale `.pglite` dans le worktree.

Ces dénombrements sont des observations de l'arborescence, pas des mesures de couverture de tests.

<a id="source-01-audit-general-projet-4-technologies-et-dépendances"></a>
### 4. Technologies et dépendances

<a id="source-01-audit-general-projet-41-application-web"></a>
#### 4.1 Application Web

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

<a id="source-01-audit-general-projet-42-données-science-et-application-historique"></a>
#### 4.2 Données Science et application historique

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

<a id="source-01-audit-general-projet-5-points-dentrée-et-commandes"></a>
### 5. Points d'entrée et commandes

<a id="source-01-audit-general-projet-51-application-web"></a>
#### 5.1 Application Web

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

<a id="source-01-audit-general-projet-52-pages"></a>
#### 5.2 Pages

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

<a id="source-01-audit-general-projet-53-routes-api"></a>
#### 5.3 Routes API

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

<a id="source-01-audit-general-projet-6-modules-et-composants"></a>
### 6. Modules et composants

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

<a id="source-01-audit-general-projet-7-configuration-et-déploiement"></a>
### 7. Configuration et déploiement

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

<a id="source-01-audit-general-projet-8-authentification-données-et-intégrations-observées"></a>
### 8. Authentification, données et intégrations observées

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

<a id="source-01-audit-general-projet-9-tests-et-documentation-existants"></a>
### 9. Tests et documentation existants

<a id="source-01-audit-general-projet-91-tests"></a>
#### 9.1 Tests

Il existe 109 fichiers de test sous `src/`, principalement des tests Vitest adjacents
au code testé. Ils couvrent notamment les moteurs MRR/facturation/cut-off, les clients,
les intégrations Pennylane/Power BI, l'accès, les prédictions et les composants UI.

Aucun test n'a été exécuté pendant cette sous-tâche. Aucun résultat de test n'est donc
déclaré réussi. La stratégie ci-dessus est confirmée par `vitest.config.mts`,
`package.json` et les fichiers `*.test.ts`/`*.test.tsx`.

<a id="source-01-audit-general-projet-92-documentation-existante"></a>
#### 9.2 Documentation existante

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

<a id="source-01-audit-general-projet-10-premières-observations"></a>
### 10. Premières observations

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

<a id="source-01-audit-general-projet-11-éléments-à-approfondir"></a>
### 11. Éléments à approfondir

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

<a id="source-01-audit-general-projet-12-limites-de-laudit"></a>
### 12. Limites de l'audit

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

<a id="source-01-audit-general-projet-13-sources-principales-examinées"></a>
### 13. Sources principales examinées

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

<a id="source-01-audit-general-projet-14-contrôles-effectués"></a>
### 14. Contrôles effectués

- lecture intégrale du guide d'exécution ;
- inventaire des dossiers de premier niveau ;
- inventaire des pages et routes API ;
- inventaire des modules, schémas et scripts ;
- comptage des sources, tests, migrations et documents ;
- vérification des commandes déclarées dans `package.json` ;
- lecture des configurations Next.js, Vercel, Vitest, Drizzle, Biome et GitHub Actions ;
- vérification de l'état Git en début d'audit ;
- vérification de la présence ou absence des répertoires générés.

<a id="source-01-audit-general-projet-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Cartographie du dépôt et consolidation des constats de la sous-tâche 1. |


---

<a id="source-01-presentation-generale-présentation-générale-opencell-finance"></a>
## Présentation générale — Opencell Finance

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date :** 7 décembre 2026  
**Statut :** synthèse consolidée des sous-tâches 1 à 5

<a id="source-01-presentation-generale-sommaire"></a>
### Sommaire

- [1. Objet](#source-01-presentation-generale-1-objet)
- [2. Public](#source-01-presentation-generale-2-public)
- [3. Principales fonctions](#source-01-presentation-generale-3-principales-fonctions)
- [4. Architecture synthétique](#source-01-presentation-generale-4-architecture-synthétique)
- [5. Technologies principales](#source-01-presentation-generale-5-technologies-principales)
- [6. Données principales](#source-01-presentation-generale-6-données-principales)
- [7. Déploiement](#source-01-presentation-generale-7-déploiement)
- [8. Sécurité synthétique](#source-01-presentation-generale-8-sécurité-synthétique)
- [9. État vérifié](#source-01-presentation-generale-9-état-vérifié)
- [10. Références documentaires](#source-01-presentation-generale-10-références-documentaires)
- [11. Historique](#source-01-presentation-generale-11-historique)

<a id="source-01-presentation-generale-1-objet"></a>
### 1. Objet

Opencell Finance est une application Web interne destinée aux équipes financières pour piloter
le MRR, préparer la facturation, préparer les écritures de clôture, suivre les retards et
consulter les informations liées aux données, clients et prédictions.

L'application active est une application Next.js 16 avec React 19. L'ancien projet Python/Streamlit
resté dans `legacy/` est une référence fonctionnelle archivée et non l'application Web déployée.

Sources :

- `src/modules/registry.ts`
- `src/app/(app)/`
- `legacy/README.md`
- `package.json`

<a id="source-01-presentation-generale-2-public"></a>
### 2. Public

- développeurs chargés de maintenir, installer et faire évoluer l'application ;
- utilisateurs financiers disposant d'un profil `viewer` ou `editor` ;
- administrateurs gestionnaires des accès ;
- responsables techniques intégrant Neon, Microsoft Entra, Power BI et Pennylane ;
- responsables métier validant les règles de facturation, cut-off, retards et prédiction.

<a id="source-01-presentation-generale-3-principales-fonctions"></a>
### 3. Principales fonctions

| Domaine | Fonction confirmée |
| --- | --- |
| MRR | Versions, scénarios, mouvements, PS, validation, historique et export |
| Facturation | Assistant de génération, contrôles, compléments, scénarios et publication |
| Cut-off | PCA, FAE, AAE, contrôles, export et publication sous garde |
| Retards | Synchronisation Pennylane, dates attendues, historique et table Power BI |
| Clients | Clients finaux/facturés, lignes, alias, rapprochements et imports |
| Données | Statut des connexions, actualisation Fact_Revenue et exports Power BI |
| Accès | Attribution, changement et révocation des rôles |
| Prédiction | Calcul rapide non publiable ; infrastructure durable gardée |

Source : `src/modules/registry.ts` et [03_Analyse_Fonctionnelle_Metier.md](./documentation_technique/03_Analyse_Fonctionnelle_Metier.md).

<a id="source-01-presentation-generale-4-architecture-synthétique"></a>
### 4. Architecture synthétique

```text
Navigateur
  -> Pages/layouts Next.js
  -> Server Components / Server Actions / Route Handlers
  -> Gardes d'authentification et rôles
  -> Modules métier
  -> Drizzle
       -> Neon PostgreSQL en production
       -> PGlite en développement/tests
  -> Microsoft Entra / Power BI / Pennylane
```

Architecture détaillée :

- [02_Architecture_Software.md](./documentation_technique/02_Architecture_Software.md)
- [../diagrammes/architecture/](./diagrammes/architecture)

<a id="source-01-presentation-generale-5-technologies-principales"></a>
### 5. Technologies principales

- Next.js 16.4.0 ;
- React 19.3.0 ;
- TypeScript strict ;
- Tailwind CSS 4 ;
- Base UI, Lucide React, Recharts, Sonner ;
- Next Intl pour français/anglais ;
- Auth.js v5 / Microsoft Entra ;
- Drizzle ORM et Drizzle Kit ;
- Neon serverless ;
- PGlite ;
- ExcelJS ;
- Decimal.js ;
- Zod ;
- Vitest ;
- Biome ;
- pnpm.

Sources : `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `next.config.ts`.

<a id="source-01-presentation-generale-6-données-principales"></a>
### 6. Données principales

La base contient notamment :

- accès et journal d'audit ;
- instantanés Fact_Revenue ;
- versions et lignes MRR ;
- publications de facturation ;
- référentiel clients ;
- brouillons et publications de cut-off ;
- factures Pennylane ;
- factures en retard et dates attendues ;
- jobs, archives et résultats prédictifs.

Le modèle complet est décrit dans [05_Modele_Donnees.md](./documentation_technique/05_Modele_Donnees.md).

<a id="source-01-presentation-generale-7-déploiement"></a>
### 7. Déploiement

- hébergement prévu : Vercel, région `fra1` ;
- base : Neon PostgreSQL ;
- CI : GitHub Actions ;
- migrations : `scripts/migrate.mjs` avant le build de production ;
- prévisualisations : migrations ignorées ;
- exécution locale : PGlite ;
- cron : synchronisation Pennylane toutes les 15 minutes.

Sources : `vercel.json`, `.github/workflows/`, `docs/DEPLOIEMENT.md`.

<a id="source-01-presentation-generale-8-sécurité-synthétique"></a>
### 8. Sécurité synthétique

- session Microsoft Entra avec JWT ;
- rôles `viewer`, `editor`, `admin` ;
- garde utilisateur sur les lectures ;
- garde éditeur/admin sur les modifications ;
- administrateurs de secours configurables ;
- secrets côté serveur ;
- exports externes protégés par jetons porteurs ;
- prédiction privée avec garde-fous multi-environnement.

Les mécanismes détaillés seront consolidés dans `08_Securite_Maintenance.md`.

<a id="source-01-presentation-generale-9-état-vérifié"></a>
### 9. État vérifié

Confirmé dans le code :

- pages et modules enregistrés ;
- routes API ;
- schémas Drizzle ;
- intégrations ;
- commandes déclarées ;
- garde-fous des prédictions.

Non vérifié dans cette synthèse :

- démarrage réel du dépôt ;
- tests exécutés ;
- appels externes ;
- valeurs de production ;
- comportement de l'interface dans un navigateur ;
- procédures humaines de sauvegarde/restauration.

<a id="source-01-presentation-generale-10-références-documentaires"></a>
### 10. Références documentaires

- [01_Audit_General_Projet.md](./documentation_technique/01_Audit_General_Projet.md)
- [02_Architecture_Software.md](./documentation_technique/02_Architecture_Software.md)
- [03_Analyse_Fonctionnelle_Metier.md](./documentation_technique/03_Analyse_Fonctionnelle_Metier.md)
- [04_Algorithmes_Traitements.md](./documentation_technique/04_Algorithmes_Traitements.md)
- [05_Modele_Donnees.md](./documentation_technique/05_Modele_Donnees.md)
- [07_API_Integrations.md](./documentation_technique/07_API_Integrations.md)

<a id="source-01-presentation-generale-11-historique"></a>
### 11. Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Première présentation consolidée |


---

<a id="source-02-architecture-software-analyse-de-larchitecture-logicielle"></a>
## Analyse de l'architecture logicielle

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 2 du guide d'exécution  
**Statut :** architecture déduite directement des sources TypeScript/Next.js présentes dans le dépôt
**Consolidation :** reprise dans les livrables 6 : [01_Presentation_Generale.md](./documentation_technique/01_Presentation_Generale.md),
[03_Specifications_Fonctionnelles_Techniques.md](./documentation_technique/03_Specifications_Fonctionnelles_Techniques.md)

<a id="source-02-architecture-software-sommaire"></a>
### Sommaire

- [1. Objet et périmètre](#source-02-architecture-software-1-objet-et-périmètre)
- [2. Architecture générale](#source-02-architecture-software-2-architecture-générale)
- [3. Couches logicielles](#source-02-architecture-software-3-couches-logicielles)
- [4. Authentification, sessions et autorisations](#source-02-architecture-software-4-authentification-sessions-et-autorisations)
- [5. Flux principaux](#source-02-architecture-software-5-flux-principaux)
- [6. API internes](#source-02-architecture-software-6-api-internes)
- [7. Intégrations externes](#source-02-architecture-software-7-intégrations-externes)
- [8. Journalisation et gestion des erreurs](#source-02-architecture-software-8-journalisation-et-gestion-des-erreurs)
- [9. Modes d'exécution et déploiement](#source-02-architecture-software-9-modes-dexécution-et-déploiement)
- [10. Diagrammes disponibles](#source-02-architecture-software-10-diagrammes-disponibles)
- [11. Limites et éléments à approfondir](#source-02-architecture-software-11-limites-et-éléments-à-approfondir)
- [12. Vérification de complétude](#source-02-architecture-software-12-vérification-de-complétude-de-la-sous-tâche)
- [Historique](#source-02-architecture-software-historique)

<a id="source-02-architecture-software-1-objet-et-périmètre"></a>
### 1. Objet et périmètre

Ce document décrit l'architecture réellement mise en œuvre dans le dépôt Opencell Finance.
Il couvre le frontend, les couches serveur, les actions métier, les routes API, l'accès aux données,
l'authentification, les intégrations externes, les tâches planifiées, le worker de prédiction et les
modes de déploiement configurés.

Les conclusions sont limitées aux sources examinées. Aucune capacité externe n'est déclarée disponible
simplement parce qu'un connecteur est présent : la configuration effective n'a pas été consultée.

<a id="source-02-architecture-software-2-architecture-générale"></a>
### 2. Architecture générale

<a id="source-02-architecture-software-21-type-dapplication"></a>
#### 2.1 Type d'application

Opencell Finance est une application monolithique Next.js déployée principalement sur Vercel.
Elle utilise une architecture modulaire centrée sur les dossiers `src/app/`, `src/modules/`,
`src/components/` et `src/lib/`.

Une couche Frontend React s'appuie sur des Server Components, des composants client marqués
`"use client"` lorsque nécessaire, des Server Actions et des Route Handlers. Le backend n'est pas
séparé dans un autre dépôt ou serveur applicatif : il est réparti dans les modules TypeScript du
dépôt Next.js et dans les routes de `src/app/api/`.

Sources principales :

- `src/app/layout.tsx`
- `src/app/(app)/layout.tsx`
- `src/modules/registry.ts`
- `src/app/api/`
- `src/modules/`

<a id="source-02-architecture-software-22-frontend"></a>
#### 2.2 Frontend

Le layout racine initialise les polices, Next Intl, le thème, les notifications `sonner` et le
contexte d'outils. La charte est appliquée par les composants shell et les primitives UI.

Le layout authentifié vérifie l'utilisateur courant, redirige les utilisateurs non connectés vers
`/login`, affiche un écran refusé lorsque aucun rôle n'est attribué et affiche une bannière
lecture seule au rôle `viewer`.

Les pages sont organisées dans le routeur App Router Next.js :

- `/mrr`
- `/facturation`
- `/cut-off`
- `/retards`
- `/prediction`
- `/clients`
- `/donnees`
- `/acces`

La racine `/` redirige vers `/facturation`. Le module `/acces` est aussi redirigé côté page lorsque
l'utilisateur n'est pas administrateur.

Sources :

- `src/app/layout.tsx`
- `src/app/(app)/layout.tsx`
- `src/app/(app)/page.tsx`
- `src/app/(app)/acces/page.tsx`
- `src/modules/registry.ts`

<a id="source-02-architecture-software-23-backend-et-logique-métier"></a>
#### 2.3 Backend et logique métier

Chaque domaine possède un dossier sous `src/modules/` :

| Domaine | Responsabilité représentée dans le code |
| --- | --- |
| `mrr` | Versions, scénarios, lignes, PS, historique, mouvements, validation |
| `billing` | Lecture des sources MRR, compléments, moteur de prévision et publication |
| `cutoff` | Drafts PCA/FAE/AAE, extraction, simulation, publication et accruals |
| `overdue` | Synchronisation Pennylane, validation des dates, historique et intégration locale |
| `payment-prediction` | Jobs, contrats, archives, moteur approuvé, revue, exports et T15 |
| `clients` | Clients finaux, clients facturés, lignes, alias et rapprochements |
| `admin` | Attribution et révocation des rôles |
| `donnees` | Export Power BI et affichage des sources |

La logique métier n'est pas concentrée dans les routes HTTP : elle est principalement implémentée dans
`src/modules/*` ou `src/lib/integrations/*`, puis appelée par les Server Actions et les Route Handlers.

Exemples confirmés :

- MRR : `mrr/server/actions.ts` appelle les repositories de `mrr/server/`;
- facturation : `billing/actions.ts` charge les données puis les moteurs du dossier `billing/engine/`;
- cut-off : `cutoff/actions.ts` appelle les moteurs PCA/FAE/AAE et les repositories associés ;
- clients : `clients/actions.ts` appelle `clients/server/repository.ts` et `clients/core/`;
- prédiction : les routes API appellent `payment-prediction/service.ts`, `repository.ts` et le worker ;
- retards : `overdue/actions.ts` appelle `overdue/validation.ts`, `overdue/queries.ts` et `overdue/sync.ts`.

<a id="source-02-architecture-software-3-couches-logicielles"></a>
### 3. Couches logicielles

```text
Navigateur / composants client
            |
            v
Pages Next.js + layout + composants UI
            |
            v
Server Components / Server Actions / Route Handlers
            |
            v
Garde d'authentification + garde de rôles
            |
            v
Services métier / moteurs / intégrations
            |
            v
Drizzle + getDb()
       /       \
      v         v
 Neon/PostgreSQL  PGlite local
       |
       v
Power BI / Pennylane / Microsoft Entra
```

<a id="source-02-architecture-software-31-couche-présentation"></a>
#### 3.1 Couche présentation

- React 19 et Next.js 16;
- composants client pour les interactions, formulaires, filtres, progression de lots et notifications ;
- Server Components pour les layouts et certaines pages ;
- Next Intl pour les messages français/anglais ;
- Sonner pour les erreurs et confirmations ;
- composants UI internes sous `src/components/ui/`.

<a id="source-02-architecture-software-32-couche-application"></a>
#### 3.2 Couche application

Les Server Actions exposées sous `"use server"` constituent une frontière applicative interne. Elles
appellent systématiquement `requireUser()` pour la lecture ou `requireEditor()`/`requireAdmin()`
pour les modifications, selon les domaines concernés.

Les Route Handlers sont utilisés pour les opérations longues, les flux NDJSON, les téléchargements,
les syncs programmées, les exports Power BI et les opérations prédictives.

Les routes API ne passent pas sous le proxy NextAuth : `src/proxy.ts` laisse explicitement les chemins
commençant par `/api` hors du proxy de page. Chaque route concernée doit donc appliquer sa propre garde.
Cette règle est visible dans les routes Pennylane, Power BI export/données et les routes de prédiction :
elles appellent explicitement une garde applicative ou un jeton, sans dépendre du proxy de page.

<a id="source-02-architecture-software-33-couche-domaine"></a>
#### 3.3 Couche domaine

Cette couche contient les moteurs, validations, transformations et repositories de `src/modules/`.
Elle utilise des types ISO pour les dates, `Decimal.js` ou des chaînes numériques pour les montants
et des schémas Zod pour valider les entrées à la frontière.

Le comportement réel varie selon les modules : certains calculs sont locaux au navigateur ou aux
Server Actions, tandis que d'autres exécutent des lots bornés côté serveur.

<a id="source-02-architecture-software-34-couche-données"></a>
#### 3.4 Couche données

Tout accès applicatif passe par `getDb()` dans `src/lib/db/index.ts`.

- avec `DATABASE_URL` : Neon serverless et pilote Drizzle PostgreSQL ;
- sans `DATABASE_URL` : PGlite local dans `.pglite/`, sauf mode mémoire pour les tests ;
- en local, le schéma est synchronisé automatiquement ;
- en production, les migrations du dossier `drizzle/` sont appliquées avant le build.

Le schéma est centralisé dans `src/lib/db/schema/index.ts`. Les modules possèdent chacun un fichier
de schéma : accès, facturation, clients, cut-off, MRR, retards, prédiction et factures Pennylane.

<a id="source-02-architecture-software-4-authentification-sessions-et-autorisations"></a>
### 4. Authentification, sessions et autorisations

<a id="source-02-architecture-software-41-authentification"></a>
#### 4.1 Authentification

Microsoft Entra ID est configuré comme fournisseur Microsoft Entra dans Auth.js.

Les éléments confirmés sont :

- vérification que le tenant du profil correspond à `TENANT_ID` ;
- stockage de la session dans un JWT ;
- durée maximale configurée de 12 heures ;
- page de connexion personnalisée `/login` ;
- authentification compatible Edge dans `src/auth.config.ts` ;
- proxy Next.js 16 pour protéger les pages ;
- contournement local limité à `AUTH_DEV_BYPASS=1`, hors production et hors Vercel.

Sources :

- `src/auth.config.ts`
- `src/auth.ts`
- `src/proxy.ts`
- `src/app/(auth)/login/page.tsx`
- `src/lib/server/session.ts`
- `src/lib/server/env.ts`

<a id="source-02-architecture-software-42-rôles"></a>
#### 4.2 Rôles

La hiérarchie applicative est :

```text
viewer < editor < admin
```

Les gardes sont centralisées dans `src/lib/server/session.ts` :

- `requireUser()` exige au moins `viewer`;
- `requireEditor()` exige `editor` ou `admin`;
- `requireAdmin()` exige `admin`.

Le rôle est obtenu depuis la table `app_user`, sauf les adresses présentes dans `ADMIN_EMAILS`,
qui sont toujours administrateurs. Tout compte Microsoft absent du référentiel a un rôle `null`
et est authentifié mais non autorisé.

Sources :

- `src/lib/core/roles.ts`
- `src/lib/server/access.ts`
- `src/lib/server/session.ts`
- `src/lib/db/schema/access.ts`

<a id="source-02-architecture-software-43-protection-des-routes"></a>
#### 4.3 Protection des routes

Deux niveaux existent :

1. le proxy protège les pages et redirige les visiteurs non connectés ;
2. les layouts, Server Actions et routes API vérifient les rôles serveur.

Le proxy ne vérifie pas l'accès métier par module : il vérifie surtout la présence d'une session.
L'autorisation finale dépend des appels à `requireUser`, `requireEditor`, `requireAdmin` ou aux
équivalents prédictifs et Power BI.

Une exception confirme la séparation : le cron Pennylane est appelé sans session et contrôlé par
`CRON_SECRET`, avec garde bearer et longueur minimale. Le lancement manuel Pennylane exige un éditeur.

<a id="source-02-architecture-software-5-flux-principaux"></a>
### 5. Flux principaux

<a id="source-02-architecture-software-51-connexion"></a>
#### 5.1 Connexion

1. Le navigateur ouvre une page protégée.
2. `src/proxy.ts` redirige vers `/login` sans session.
3. Auth.js redirige vers Microsoft Entra ID.
4. Le callback vérifie le tenant.
5. Le layout applicatif récupère l'utilisateur avec `getCurrentUser()`.
6. Le rôle est résolu depuis `app_user` ou `ADMIN_EMAILS`.
7. Le layout autorise les composants ou affiche l'écran refusé.

<a id="source-02-architecture-software-52-lecture-ou-modification-mrr"></a>
#### 5.2 Lecture ou modification MRR

1. La page MRR charge son workspace.
2. Une Server Action appelle `requireUser()` ou `requireEditor()`.
3. L'action lit ou modifie les tables MRR via Drizzle.
4. Les actions éditeur prennent l'e-mail Entra comme acteur du journal.
5. Le repository vérifie les révisions et applique les modifications.
6. Le résultat est renvoyé au composant client, qui rafraîchit l'interface.

<a id="source-02-architecture-software-53-actualisation-factrevenue"></a>
#### 5.3 Actualisation Fact_Revenue

1. Le composant client appelle `POST /api/fact-revenue`.
2. La route vérifie le rôle éditeur.
3. Elle résout la configuration Microsoft/Power BI.
4. Elle interroge le jeu de données avec DAX via Microsoft client credentials.
5. Elle diffuse une progression NDJSON.
6. Elle remplace ou crée l'instantané de lignes réelles dans Neon/PGlite.
7. Le navigateur affiche les avertissements et recharge les données serveur.

<a id="source-02-architecture-software-54-extraction-par-lots"></a>
#### 5.4 Extraction par lots

Plusieurs traitements sont conçus pour reprendre au-delà des limites Vercel :

- extraction PCA par `cutoff_extraction_job`;
- synchronisation des factures Pennylane par lots avec curseur;
- export Power BI par plan et partitions;
- synchronisation des retards par lots;
- worker de prédiction durable hors Vercel.

Le navigateur ou l'appelant suivant reprend l'exécution avec un identifiant ou un état persistant.

<a id="source-02-architecture-software-55-job-de-prédiction"></a>
#### 5.5 Job de prédiction

1. Une route API vérifie l'origine, le JSON, le rôle éditeur et l'activation.
2. `queuePredictionRun()` prépare ou retrouve un run idempotent.
3. Le job est persisté dans PostgreSQL avec son identifiant de portée.
4. Le worker séparé s'exécute uniquement hors Vercel, avec `DATABASE_URL` obligatoire.
5. Le worker revendique un job, vérifie l'artefact moteur et lit les sources partagées.
6. Il écrit l'état, les archives et les résultats immuables.
7. Les routes de lecture permettent de suivre le job, ses résultats, sa revue et ses exports.

Les gardes de configuration peuvent bloquer le module même si la page ou le worker est lancé.
Le dépôt indique que `PAYMENT_PREDICTION_ENABLED` est désactivé par défaut.

Sources :

- `src/app/api/prediction/`
- `src/modules/payment-prediction/config.ts`
- `src/modules/payment-prediction/service.ts`
- `src/modules/payment-prediction/worker.ts`
- `scripts/prediction-worker.ts`
- `src/lib/db/schema/payment-prediction.ts`

<a id="source-02-architecture-software-6-api-internes"></a>
### 6. API internes

<a id="source-02-architecture-software-61-server-actions"></a>
#### 6.1 Server Actions

Les Server Actions sont utilisées pour les opérations métier intégrées à une page :

- MRR : création, édition, validation, archivage, historique ;
- facturation : lecture des sources, compléments, publication ;
- cut-off : brouillons, simulation, FAE, préparation et publication ;
- clients : CRUD, alias, fusions, import et construction ;
- retards : validation des dates, historique et simulation locale ;
- administration : attribution et révocation des accès.

<a id="source-02-architecture-software-62-route-handlers"></a>
#### 6.2 Route Handlers

Les principaux groupes sont :

| Groupe | Responsabilité |
| --- | --- |
| `/api/auth/*` | Auth.js |
| `/api/fact-revenue` | Extraction de Fact_Revenue |
| `/api/mrr/forecast` | Extraction des données prévisionnelles MRR |
| `/api/cutoff/pca` | Extraction PCA par lots |
| `/api/pennylane/invoices/sync` | Synchronisation des factures |
| `/api/overdue/sync` | Synchronisation incrémentale des retards |
| `/api/powerbi/*` | Export, données DAX et actualisation |
| `/api/prediction/*` | Jobs, calcul, résultats, revue, T15 et exports |

Les Route Handlers utilisent des réponses JSON, NDJSON, des streams ou des échanges paginés.
Le corps des prédictions est borné, validé avec Zod et vérifié par l'origine.

<a id="source-02-architecture-software-63-inventaire-des-méthodes-confirmées"></a>
#### 6.3 Inventaire des méthodes confirmées

| Route | Méthodes confirmées | Garde ou mécanisme observable |
| --- | --- | --- |
| `/api/auth/[...nextauth]` | GET, POST | Handlers Auth.js |
| `/api/fact-revenue` | POST | Utilisateur éditeur |
| `/api/mrr/forecast` | POST | Utilisateur éditeur |
| `/api/cutoff/pca` | POST, GET | Éditeur pour POST, utilisateur pour GET |
| `/api/pennylane/invoices/sync` | GET, POST | Secret `CRON_SECRET` pour GET ; éditeur pour POST |
| `/api/overdue/sync` | POST | Utilisateur éditeur |
| `/api/powerbi/refresh` | POST, GET | Éditeur pour POST, utilisateur pour GET |
| `/api/powerbi/export` | POST | Utilisateur |
| `/api/powerbi/data/[dataset]` | GET | Jeton porteur `POWERBI_EXPORT_TOKEN` |
| `/api/prediction/calculate` | POST | Éditeur et origine |
| `/api/prediction/runs` | POST | Éditeur, JSON borné, origine |
| `/api/prediction/runs/[runId]` | GET | Utilisateur / portée prédiction |
| `/api/prediction/runs/[runId]/cancel` | POST | Éditeur / portée prédiction |
| `/api/prediction/runs/[runId]/results` | GET | Utilisateur / filtres |
| `/api/prediction/runs/[runId]/export` | GET | Utilisateur / portée prédiction |
| `/api/prediction/runs/[runId]/review` | GET, POST | Revue selon rôle / portée |
| `/api/prediction/runs/[runId]/monitoring` | GET | Utilisateur / portée prédiction |
| `/api/prediction/runs/[runId]/monitoring/register` | POST | Utilisateur / portée prédiction |
| `/api/prediction/runs/[runId]/monitoring/reconcile` | POST | Utilisateur / portée prédiction |
| `/api/prediction/runs/[runId]/monitoring/sign` | POST | Utilisateur / portée prédiction |

Ce tableau est issu des exports directs présents dans les fichiers `route.ts`. Aucun méthode HTTP
supplémentaire n'a été inventée.

<a id="source-02-architecture-software-7-intégrations-externes"></a>
### 7. Intégrations externes

<a id="source-02-architecture-software-71-microsoft-entra"></a>
#### 7.1 Microsoft Entra

- le serveur obtient un jeton OAuth client credentials pour Power BI ou Microsoft Graph ;
- les jetons sont conservés en mémoire jusqu'à cinq minutes avant expiration ;
- les secrets ne sont pas inclus dans les messages d'erreur ;
- le même tenant/application peut être partagé par le SSO, Graph et Power BI.

Sources :

- `src/lib/integrations/microsoft/token.ts`
- `src/lib/integrations/microsoft/graph.ts`
- `src/lib/server/env.ts`

**Portée vérifiée :** le module Graph fournit un transport Microsoft injectable
(`appTransport()`), mais aucune route active appelant Graph n'a été identifiée dans
`src/app/api/` lors de cette sous-tâche. Son usage métier reste donc à confirmer.

<a id="source-02-architecture-software-72-power-bi"></a>
#### 7.2 Power BI

Power BI est utilisé pour lire les données du modèle sémantique, notamment `Fact_Revenue`,
exporter des tables et actualiser le modèle.

L'intégration utilise l'API REST Power BI :

- résolution du dataset à partir de l'espace de travail ;
- requêtes DAX `Execute Queries`;
- découpage des résultats ;
- reprises limitées en cas de limitation ;
- export en NDJSON pour éviter la limite des réponses Vercel ;
- génération des classeurs côté navigateur.

Sources :

- `src/lib/integrations/powerbi/client.ts`
- `src/lib/integrations/powerbi/table-export.ts`
- `src/lib/integrations/powerbi/fact-revenue.ts`
- `src/app/api/powerbi/`

<a id="source-02-architecture-software-73-pennylane"></a>
#### 7.3 Pennylane

Le client HTTP Pennylane API v2 fournit pagination par curseur, reprise sur certains statuts,
timeout, identifiant de corrélation et garde-fous d'écriture.

Une opération d'écriture exige :

- un token et un identifiant de société ;
- `PENNYLANE_READ_ONLY=false`;
- `PENNYLANE_DRY_RUN=false`;
- et, pour la production, `PENNYLANE_ALLOW_PRODUCTION_WRITES=true`.

La synchronisation planifiée des factures est une exception à `requireUser()` et est protégée par
`CRON_SECRET`.

Sources :

- `src/lib/integrations/pennylane/client.ts`
- `src/lib/integrations/pennylane/invoice-sync.ts`
- `src/app/api/pennylane/invoices/sync/route.ts`
- `src/lib/server/env.ts`

<a id="source-02-architecture-software-74-worker-de-prédiction"></a>
#### 7.4 Worker de prédiction

Le worker est un processus Node.js séparé, sans Route Handler, lancé par
`pnpm prediction:worker`.

Il est explicitement refusé sur Vercel et exige une base PostgreSQL partagée :

- pas de PGlite partagé ;
- revendication atomique de jobs ;
- politique de relance bornée ;
- lectures depuis la base ;
- moteur approuvé vérifié avant exécution ;
- aucun accès HTTP prévu depuis le navigateur.

Source : `scripts/prediction-worker.ts`.

<a id="source-02-architecture-software-8-journalisation-et-gestion-des-erreurs"></a>
### 8. Journalisation et gestion des erreurs

<a id="source-02-architecture-software-81-journal-daudit"></a>
#### 8.1 Journal d'audit

La table `audit_log` conserve l'acteur, le module, l'action, l'entité, l'identifiant et les états
avant/après en JSON. Elle est alimentée notamment par MRR, facturation, cut-off, clients,
administration, Power BI et prédiction.

L'acteur de l'audit est l'e-mail Entra pour les actions utilisateur. Les actions locales du worker
reportent aussi des informations dans les repositories de prédiction.

Source : `src/lib/db/schema/shared.ts`.

<a id="source-02-architecture-software-82-erreurs-applicatives"></a>
#### 8.2 Erreurs applicatives

- Zod produit des erreurs d'entrée invalides dans les Server Actions et les routes ;
- les erreurs métier sont retournées sous forme de message lisible dans certaines actions ;
- les Route Handlers retournent généralement JSON ou NDJSON avec le code HTTP approprié ;
- les routes prédictives normalisent les erreurs en objet `{ status, code, publicationAuthorized }`;
- les intégrations Pennylane et Power BI traduisent les statuts HTTP en messages utilisateur ;
- le frontend affiche les succès, avertissements et erreurs avec Sonner.

Le dépôt ne montre pas de système centralisé d'observabilité externe dans les sources examinées.
L'audit de base, les messages d'erreur, les états de jobs et les routes de statut constituent les
mécanismes visibles. Aucun niveau de journalisation central ou outil APM n'est identifié.

<a id="source-02-architecture-software-9-modes-dexécution-et-déploiement"></a>
### 9. Modes d'exécution et déploiement

<a id="source-02-architecture-software-91-développement-local"></a>
#### 9.1 Développement local

- Next.js lancé par `pnpm dev`;
- PGlite local sans `DATABASE_URL`;
- schéma synchronisé automatiquement ;
- bypass Auth.js possible uniquement en local hors Vercel ;
- worker de prédiction impossible avec PGlite partagé.

<a id="source-02-architecture-software-92-ci"></a>
#### 9.2 CI

GitHub Actions exécute, sur Node.js 22 :

1. pnpm install avec verrou ;
2. Biome lint ;
3. génération des types Next.js puis TypeScript ;
4. Vitest ;
5. build Next.js.

Source : `.github/workflows/validate.yml`.

<a id="source-02-architecture-software-93-production-vercel"></a>
#### 9.3 Production Vercel

Le workflow manuel GitHub de production lance `vercel build --prod` sur son runner, puis
`vercel deploy --prebuilt --prod`. Le `buildCommand` configuré pour Vercel :

- installe les dépendances avec pnpm ;
- exécute `scripts/migrate.mjs` puis `pnpm build`.

Le projet Vercel est configuré dans la région `fra1` et planifie la synchronisation des factures
Pennylane toutes les 15 minutes.

Les prévisualisations ignorent les migrations pour éviter d'utiliser la base de production. Le workflow
GitHub de validation (`validate.yml`) n'effectue pas ce déploiement.

Sources :

- `vercel.json`
- `scripts/migrate.mjs`
- `.github/workflows/deploy-prod.yml`
- `next.config.ts`

<a id="source-02-architecture-software-94-worker-séparé"></a>
#### 9.4 Worker séparé

Le worker de prédiction est conçu pour tourner hors Vercel sur une machine disposant :

- de `DATABASE_URL` partagée avec l'application ;
- du moteur Python/artefacts approuvés ;
- des variables privées de prédiction ;
- du répertoire du worker et du référentiel clients.

Ce déploiement n'est pas décrit comme une nouvelle route ou fonction Vercel.

<a id="source-02-architecture-software-10-diagrammes-disponibles"></a>
### 10. Diagrammes disponibles

- Vue contexte : `../diagrammes/architecture/01_context.mmd`
- Vue composants : `../diagrammes/architecture/02_components.mmd`
- Vue déploiement : `../diagrammes/architecture/03_deployment.mmd`
- Séquences des parcours actifs : `../diagrammes/architecture/04_sequences.mmd`
- Séquence du parcours prédictif durable optionnel : `../diagrammes/architecture/05_sequence_prediction_durable.mmd`

Ces fichiers Mermaid représentent uniquement des composants présents ou des relations directement
confirmées dans les sources. Le parcours prédictif durable est séparé du calcul rapide présenté dans
`/prediction`; ses deux drapeaux d'activation sont désactivés par défaut. Les éléments externes non
configurés restent nommés comme dépendances potentielles, sans déclaration de disponibilité effective.

<a id="source-02-architecture-software-11-limites-et-éléments-à-approfondir"></a>
### 11. Limites et éléments à approfondir

- aucun lancement Next.js n'a été effectué : l'existence réelle des dépendances installées et des
  variables d'environnement n'a pas été vérifiée ;
- aucune interface ni appel externe n'a été observé ;
- la configuration `PAYMENT_PREDICTION_ENABLED=false` dans l'exemple indique que le parcours est
  bloqué par défaut, mais l'état réel de production n'est pas connu ;
- certains mécanismes d'écriture Pennylane et SharePoint doivent être vérifiés par sous-tâche
  ultérieure et des tests métier ;
- les fonctions exactes du système d'exploitation, des sauvegardes et de la restauration ne sont pas
  présentes dans les sources analysées ;
- aucun outil APM, journal centralisé ou procédure de rotation des logs n'a été identifié.

<a id="source-02-architecture-software-12-vérification-de-complétude-de-la-sous-tâche"></a>
### 12. Vérification de complétude de la sous-tâche

| Attendu | Contrôle réalisé | Statut |
| --- | --- | --- |
| Technologies frontend/backend | Lecture de `package.json`, layouts, pages et configurations | Confirmé |
| Couches logicielles | Frontend, application, domaine, données et intégrations cartographiés | Confirmé |
| Points d'entrée et routes | 10 pages, 20 fichiers de routes et méthodes HTTP inventoriés | Confirmé |
| Appels entre composants | Server Actions, Route Handlers, repositories et integrations rapprochés | Confirmé |
| Authentification, sessions, droits | Auth.js, JWT, proxy, rôles et gardes documentés | Confirmé |
| API internes et externes | Regroupements internes et intégrations Entra, Power BI, Pennylane | Confirmé |
| Journalisation et erreurs | `audit_log`, Zod, réponses JSON/NDJSON et Sonner | Confirmé |
| Exécution et déploiement | Local/PGlite, Vitest, CI, Vercel, migrations, worker | Confirmé |
| Diagramme de vue d'ensemble | `01_context.mmd` créé | Confirmé |
| Diagramme composants | `02_components.mmd` créé | Confirmé |
| Diagramme de déploiement | `03_deployment.mmd` créé | Confirmé |
| Séquences des parcours actifs et durable optionnel | `04_sequences.mmd`, `05_sequence_prediction_durable.mmd` | Confirmé |
| Validation syntaxique Mermaid | Cinq diagrammes d’architecture rendus lors de la sous-tâche 9 avec Mermaid CLI 12.2.0 / Mermaid 12.4.1 | Confirmé après validation ultérieure |

**Conclusion de sous-tâche 2 :** l'analyse d'architecture est substantielle et traçable vers les sources.
Le rendu Mermaid, non exécuté lors de la sous-tâche 2, a été effectué lors de la sous-tâche 9. Aucun
lancement applicatif, appel externe ni accès aux valeurs de production n'est attesté par ce document.

<a id="source-02-architecture-software-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Analyse de l’architecture et mise à jour des contrôles de diagrammes après la sous-tâche 9. |


---

<a id="source-03-analyse-fonctionnelle-metier-analyse-fonctionnelle-et-métier"></a>
## Analyse fonctionnelle et métier

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 3 du guide d'exécution  
**Statut :** comportements confirmés dans les pages, composants, Server Actions, routes API et moteurs présents

<a id="source-03-analyse-fonctionnelle-metier-sommaire"></a>
### Sommaire

- [1. Objet](#source-03-analyse-fonctionnelle-metier-1-objet)
- [2. Statut des informations](#source-03-analyse-fonctionnelle-metier-2-statut-des-informations)
- [3. Accès commun et droits](#source-03-analyse-fonctionnelle-metier-3-accès-commun-et-droits)
- [4. Module MRR](#source-03-analyse-fonctionnelle-metier-4-module-mrr)
- [5. Module Base de facturation](#source-03-analyse-fonctionnelle-metier-5-module-base-de-facturation)
- [6. Module Cut-off](#source-03-analyse-fonctionnelle-metier-6-module-cut-off)
- [7. Module Factures en retard](#source-03-analyse-fonctionnelle-metier-7-module-factures-en-retard)
- [8. Module Base clients](#source-03-analyse-fonctionnelle-metier-8-module-base-clients)
- [9. Module Sources de données](#source-03-analyse-fonctionnelle-metier-9-module-sources-de-données)
- [10. Module Gestion des accès](#source-03-analyse-fonctionnelle-metier-10-module-gestion-des-accès)
- [11. Module Prédiction du délai de règlement](#source-03-analyse-fonctionnelle-metier-11-module-prédiction-du-délai-de-règlement)
- [12. Matrice de disponibilité](#source-03-analyse-fonctionnelle-metier-12-matrice-de-disponibilité)
- [13. Erreurs transverses](#source-03-analyse-fonctionnelle-metier-13-erreurs-transverses)
- [14. Sources examinées](#source-03-analyse-fonctionnelle-metier-14-sources-examinées)
- [15. Contrôles de complétude](#source-03-analyse-fonctionnelle-metier-15-contrôles-de-complétude)
- [16. Anomalies et points restant à confirmer](#source-03-analyse-fonctionnelle-metier-16-anomalies-et-points-restant-à-confirmer)
- [Historique](#source-03-analyse-fonctionnelle-metier-historique)

<a id="source-03-analyse-fonctionnelle-metier-1-objet"></a>
### 1. Objet

Ce document décrit les fonctions offertes par les modules accessibles de l'application,
leurs acteurs, leurs écrans, leurs actions, leurs données, leurs validations et leurs dépendances.

Les formulations sont fondées sur le code présent. Elles ne remplacent pas une validation métier
des montants, critères comptables ou procédures d'exploitation.

<a id="source-03-analyse-fonctionnelle-metier-2-statut-des-informations"></a>
### 2. Statut des informations

- **Confirmé dans le code** : comportement directement visible dans une page, action, route ou moteur.
- **Confirmé dans l'interface** : constat seulement après lancement réel de l'application.
- **Déduit, à confirmer** : conséquence logique d'un traitement, sans validation métier indépendante.
- **Prévu mais non implémenté** : présence d'un registre ou d'un contrat sans parcours actif vérifié.
- **Non vérifiable** : dépendance externe ou procédure absente du dépôt.

Dans cette sous-tâche, aucun lancement navigateur n'a été effectué. Les parcours ci-dessous sont donc
confirmés dans le code, pas encore par une observation interactive de l'application.

<a id="source-03-analyse-fonctionnelle-metier-3-accès-commun-et-droits"></a>
### 3. Accès commun et droits

<a id="source-03-analyse-fonctionnelle-metier-31-acteurs"></a>
#### 3.1 Acteurs

| Rôle | Capacités confirmées |
| --- | --- |
| `viewer` | Consulte les pages et données autorisées ; lecture seule |
| `editor` | Dispose des droits de lecteur et peut modifier les données métier |
| `admin` | Dispose des droits éditeur ; gère les accès et dispose des opérations techniques prédictives |
| Aucun rôle | Compte Microsoft authentifié mais aucun accès métier |

Sources :

- `src/lib/core/roles.ts`
- `src/lib/server/session.ts`
- `src/lib/server/access.ts`
- `src/app/(app)/layout.tsx`
- `src/modules/admin/actions.ts`

<a id="source-03-analyse-fonctionnelle-metier-32-connexion"></a>
#### 3.2 Connexion

Préconditions :

- Microsoft Entra ID doit être configuré ;
- le compte doit appartenir au tenant configuré ;
- le compte doit avoir un rôle attribué ou être déclaré dans `ADMIN_EMAILS`.

Scénario nominal :

1. l'utilisateur ouvre une page protégée ;
2. l'application redirige vers `/login` si la session est absente ;
3. l'utilisateur se connecte avec Microsoft ;
4. le profil vérifie le tenant ;
5. le rôle est résolu ;
6. la barre latérale n'affiche que les modules autorisés.

Exceptions confirmées :

- aucun rôle : écran « accès refusé » et bouton de déconnexion ;
- rôle `viewer` : bannière lecture seule ;
- contournement local `AUTH_DEV_BYPASS=1` : identité locale administrateur uniquement hors production.

<a id="source-03-analyse-fonctionnelle-metier-4-module-mrr"></a>
### 4. Module MRR

<a id="source-03-analyse-fonctionnelle-metier-41-objectif"></a>
#### 4.1 Objectif

Gérer les prévisions de revenus récurrents par famille de clôture, version, scénario et ligne,
inclure les mouvements New, Upsell, Downsell, Churn et gérer les Professional Services.

Sources :

- `src/modules/registry.ts`
- `src/app/(app)/mrr/page.tsx`
- `src/modules/mrr/workspace.tsx`
- `src/modules/mrr/server/actions.ts`
- `src/modules/mrr/server/repository.ts`
- `src/lib/db/schema/mrr.ts`

<a id="source-03-analyse-fonctionnelle-metier-42-acteurs"></a>
#### 4.2 Acteurs

- `viewer` : consulte les versions, lignes, PS, historique et exports ;
- `editor` : crée, importe, modifie, valide, duplique, renomme, archive ou supprime les brouillons ;
- `admin` : mêmes droits que l'éditeur.

<a id="source-03-analyse-fonctionnelle-metier-43-écrans-et-fonctionnalités"></a>
#### 4.3 Écrans et fonctionnalités

L'écran ouvre soit la liste des versions, soit une version sélectionnée par `?v=<id>`.
Dans une version, cinq onglets sont confirmés :

- Tableau de bord ;
- Lignes MRR ;
- Clients ;
- Professional Services ;
- Historique.

Actions confirmées :

- création d'une version vide ;
- création à partir des Fact_Revenue ;
- import d'un classeur compatible ;
- duplication d'une version ;
- changement de mois de clôture ;
- ajout ou suppression d'année d'horizon ;
- ajout, modification, annulation, décalage ou suppression d'un mouvement ;
- modification du niveau MRR ;
- saisie de la grille PS ;
- alignement des mois réels depuis les faits disponibles ;
- validation ou archivage ;
- suppression d'un brouillon ;
- export Excel ;
- consultation du journal et de l'historique des mouvements.

<a id="source-03-analyse-fonctionnelle-metier-44-entrées"></a>
#### 4.4 Entrées

- mois de clôture ;
- libellé de version ;
- classeur Excel pour l'import ;
- client, code projet, nom de projet, produit, fréquence et TVA ;
- mois d'effet, type de mouvement, montant et périmètre ;
- niveaux mensuels MRR ;
- montants PS par scénario, mois et projet ;
- note de validation.

<a id="source-03-analyse-fonctionnelle-metier-45-sorties"></a>
#### 4.5 Sorties

- versions DRAFT, VALIDATED ou ARCHIVED ;
- scénarios, lignes MRR, montants mensuels et PS ;
- KPI, pont mensuel et historiques ;
- journal des modifications ;
- avertissements négatifs ;
- classeur Excel.

<a id="source-03-analyse-fonctionnelle-metier-46-règles-visibles"></a>
#### 4.6 Règles visibles

- les mois réels ≤ clôture ne sont jamais modifiés directement par une édition MRR ;
- une version ne peut être validée que si elle contient au moins une ligne MRR ou PS ;
- les contrôles bloquants doivent être validés avant le passage de DRAFT à VALIDATED ;
- les MRR négatifs non confirmés restent des avertissements et ne bloquent pas forcément la validation ;
- une révision optimiste protège contre deux utilisateurs modifiant simultanément une version ;
- la validation et les modifications écrivent le journal avec l'e-mail Entra ;
- une version validée est figée au niveau du statut ; les modifications créent plutôt une nouvelle version.

Sources :

- `src/modules/mrr/engine/edit.ts`
- `src/modules/mrr/server/repository.ts`, fonctions `validateVersion`, `discardDraft`, `archiveVersion`
- `src/modules/mrr/engine/controls.ts`
- `src/modules/mrr/server/actions.ts`

<a id="source-03-analyse-fonctionnelle-metier-47-scénarios"></a>
#### 4.7 Scénarios

Scénario nominal :

1. l'utilisateur ouvre la liste ;
2. crée ou ouvre une version ;
3. choisit un scénario ;
4. saisit les lignes, mouvements ou PS ;
5. contrôle les KPI et l'historique ;
6. valide la version ;
7. exporte ou utilise la version en facturation.

Alternatives :

- import d'un fichier compatible ;
- création à partir de Fact_Revenue ;
- duplication d'une version existante ;
- annulation d'une édition ;
- changement de clôture ou ajout d'une année.

Erreurs confirmées :

- conflit de révision ;
- horizon invalide ;
- version absente ou verrouillée ;
- contrôles bloquants ;
- données négatives non confirmées ;
- fichier incompatible.

<a id="source-03-analyse-fonctionnelle-metier-48-dépendances"></a>
#### 4.8 Dépendances

- Fact_Revenue pour les mois réels et les données initiales ;
- Power BI pour l'actualisation des faits ;
- base Neon/PGlite pour les versions ;
- module Facturation comme consommateur des versions validées.

<a id="source-03-analyse-fonctionnelle-metier-49-limites"></a>
#### 4.9 Limites

- les règles exactes de chaque mouvement sont détaillées dans l'analyse des algorithmes ;
- l'interface n'a pas été observée directement dans cette sous-tâche ;
- la disponibilité effective de Fact_Revenue dépend de Power BI.

**Préconditions principales :** utilisateur autorisé, version existante et mois de clôture valide.

**Postconditions principales :** les versions et journaux sont persistés ; un brouillon reste modifiable,
tandis qu'une version validée ou archivée ne peut pas être supprimée comme un brouillon.

<a id="source-03-analyse-fonctionnelle-metier-5-module-base-de-facturation"></a>
### 5. Module Base de facturation

<a id="source-03-analyse-fonctionnelle-metier-51-objectif"></a>
#### 5.1 Objectif

Construire une base de facturation prévisionnelle à partir d'un MRR validé ou d'un classeur MRR importé,
avec contrôles, compléments métier, scénarios, paramètres de délais et publication Neon.

Sources :

- `src/modules/billing/workspace.tsx`
- `src/modules/billing/actions.ts`
- `src/modules/billing/actions-publish.ts`
- `src/modules/billing/ui/steps.ts`
- `src/modules/billing/engine/forecast/generate.ts`
- `src/modules/billing/engine/forecast/engine.ts`

<a id="source-03-analyse-fonctionnelle-metier-52-acteurs"></a>
#### 5.2 Acteurs

- `viewer` : charge les sources, calcule à l'affichage et exporte le classeur ;
- `editor` : complète les données, modifie les lignes et publie ;
- `admin` : mêmes droits que l'éditeur.

<a id="source-03-analyse-fonctionnelle-metier-53-assistant-en-quatre-étapes"></a>
#### 5.3 Assistant en quatre étapes

1. **Source** : choisir une version MRR validée ou importer un classeur ;
2. **Contrôles** : examiner les erreurs, avertissements et points à compléter ;
3. **Réglages** : choisir les scénarios, le mode de délai et le mode strict ;
4. **Génération** : examiner, éditer, exporter et éventuellement publier.

<a id="source-03-analyse-fonctionnelle-metier-54-entrées"></a>
#### 5.4 Entrées

- classeur MRR ou identifiant de version ;
- mois de clôture ;
- scénarios disponibles ;
- délai par client, modèle ou global ;
- mode strict activé ou désactivé ;
- compléments manuels TVA, délai, catégorie, statut ou première facturation ;
- modifications ligne par ligne dans l'explorateur.

<a id="source-03-analyse-fonctionnelle-metier-55-sorties"></a>
#### 5.5 Sorties

- lignes de prévision ;
- erreurs et diagnostics ;
- classeur Excel par scénario ou consolidé ;
- publication dans une table de prévisions actives ;
- vue `billing_revenue_active` pour Power BI.

<a id="source-03-analyse-fonctionnelle-metier-56-règles-visibles"></a>
#### 5.6 Règles visibles

- les réglages sont mémorisés dans `sessionStorage` ;
- défaut : tous les scénarios, paiement `customer`, mode strict ;
- les versions validées priment sur l'import ;
- les compléments proviennent du référentiel clients, avec lecture de repli sur l'ancien stockage ;
- le strict bloque les erreurs ou données incomplètes selon les résultats du moteur ;
- l'explorateur permet des modifications locales avant publication ;
- une publication crée un run, reçoit les lignes par lots, puis devient active ;
- une nouvelle publication active remplace la publication active précédente du même mois/scénario ;
- l'export ne doit pas être confondu avec une publication en base.

Sources :

- `src/modules/billing/ui/steps.ts`
- `src/modules/billing/ui/step-settings.tsx`
- `src/modules/billing/actions.ts`
- `src/modules/billing/publish/repository.ts`
- `src/lib/db/schema/billing.ts`

<a id="source-03-analyse-fonctionnelle-metier-57-scénario-nominal"></a>
#### 5.7 Scénario nominal

1. sélectionner une version ou importer un classeur ;
2. saisir ou vérifier le mois de clôture ;
3. compléter les informations demandées ;
4. choisir les scénarios et règles de délai ;
5. contrôler les résultats ;
6. exporter et/ou publier.

Alternatives et exceptions :

- aucune version disponible : l'écran passe automatiquement en import ;
- fichier illisible ou type incompatible ;
- source expirée lors d'une complétion concurrente ;
- données incomplètes en mode strict ;
- publication interrompue ou reprise par lot.

<a id="source-03-analyse-fonctionnelle-metier-58-dépendances"></a>
#### 5.8 Dépendances

- MRR ;
- base clients ;
- instantané Fact_Revenue ;
- historique de compléments ;
- Power BI pour la lecture de la vue active.

**Préconditions principales :** utilisateur autorisé, source chargée, mois de clôture valide et
calcul réalisable.

**Postconditions principales :** un export produit un classeur local ; une publication crée une
version active dans la table des revenus facturables. Ces deux sorties restent distinctes.

<a id="source-03-analyse-fonctionnelle-metier-6-module-cut-off"></a>
### 6. Module Cut-off

<a id="source-03-analyse-fonctionnelle-metier-61-objectif"></a>
#### 6.1 Objectif

Préparer, contrôler, enregistrer, exporter et publier les écritures PCA, FAE et AAE pour un mois de clôture.

Sources :

- `src/modules/cutoff/workspace.tsx`
- `src/modules/cutoff/actions.ts`
- `src/modules/cutoff/ui/`
- `src/modules/cutoff/core/`
- `src/modules/cutoff/engines.ts`
- `src/lib/db/schema/cutoff.ts`

<a id="source-03-analyse-fonctionnelle-metier-62-acteurs"></a>
#### 6.2 Acteurs

- `viewer` : consulte les brouillons, lance les contrôles et extrait les données disponibles ;
- `editor` : sauvegarde, simule, prépare, génère et publie ;
- `admin` : mêmes droits que l'éditeur.

<a id="source-03-analyse-fonctionnelle-metier-63-écrans"></a>
#### 6.3 Écrans

Deux sections principales :

- **Accruals** : onglets FAE et AAE ;
- **Deferred revenue** : PCA.

Fonctions confirmées :

- choix du mois de clôture ;
- chargement du brouillon enregistré ;
- reprise du mois précédent ;
- chargement Pennylane ;
- chargement Neon pour les FAE ;
- saisie ou modification dans les grilles ;
- contrôle bloquant/avertissement ;
- simulation locale ;
- export de saisie ou d'écriture ;
- préparation puis publication Pennylane ;
- validation des accruals FAE.

<a id="source-03-analyse-fonctionnelle-metier-64-règles-visibles"></a>
#### 6.4 Règles visibles

- les valeurs sont conservées comme chaînes décimales ou ISO, sans conversion silencieuse en zéro ;
- les validations portent sur les lignes et sur l'équilibre débit/crédit ;
- les exports d'écriture sont bloqués si le journal est déséquilibré ;
- le PCA peut être extrait par lots enregistrés ;
- la FAE peut provenir du grand livre Pennylane ou d'une validation Neon ;
- l'AAE est disponible dans les types d'écritures du module ;
- une publication utilise un registre d'idempotence ;
- les révisions servent à éviter les modifications concurrentes ;
- les écrans vérifient les garde-fous Pennylane avant les écritures.

Sources :

- `src/modules/cutoff/core/types.ts`
- `src/modules/cutoff/engines.ts`
- `src/modules/cutoff/actions.ts`
- `src/modules/cutoff/ui/use-cutoff-draft.ts`
- `src/modules/cutoff/ui/pca-panel.tsx`
- `src/modules/cutoff/ui/fae-panel.tsx`

<a id="source-03-analyse-fonctionnelle-metier-65-scénarios"></a>
#### 6.5 Scénarios

Scénario PCA nominal :

1. choisir la clôture ;
2. lire ou extraire les factures Pennylane ;
3. laisser les contrôles identifier les lignes exploitables ;
4. ajuster ou rejeter les lignes ;
5. enregistrer ;
6. simuler/valider ;
7. préparer puis publier selon les droits Pennylane.

Scénario FAE nominal :

1. choisir la clôture ;
2. charger depuis le grand livre, depuis la validation Neon ou partir d'une grille vide ;
3. ajuster les lignes ;
4. contrôler TVA, comptes, dates et montants ;
5. valider la saisie ;
6. exporter ou publier/établir les accruals selon le parcours disponible.

Scénarios alternatifs :

- reprendre le mois précédent ;
- changer de mois avant sauvegarde ;
- relancer une extraction interrompue ;
- charger une autre source ;
- annuler ou remplacer une saisie.

<a id="source-03-analyse-fonctionnelle-metier-66-dépendances"></a>
#### 6.6 Dépendances

- Pennylane pour les factures, écritures et grand livre ;
- Fact_Revenue pour TVA et données d'accumulation ;
- Neon pour les brouillons, la validation FAE et les registres ;
- Power BI pour la lecture des accruals actifs.

<a id="source-03-analyse-fonctionnelle-metier-67-limites"></a>
#### 6.7 Limites

- la publication effective dépend des paramètres Pennylane ;
- certains mécanismes historiques SharePoint ne sont pas décrits comme actifs ;
- la validité comptable doit être validée par le métier.

**Préconditions principales :** clôture valide, droits suffisants et source d'écritures disponible.

**Postconditions principales :** le brouillon est révisé et journalisé ; une publication complète
utilise le registre d'idempotence Pennylane et ne doit être comptée comme publiée qu'après confirmation.

<a id="source-03-analyse-fonctionnelle-metier-7-module-factures-en-retard"></a>
### 7. Module Factures en retard

<a id="source-03-analyse-fonctionnelle-metier-71-objectif"></a>
#### 7.1 Objectif

Extraire les factures échues impayées depuis Pennylane, présenter leur solde et échéance,
permettre l'ajustement des dates de paiement attendues et alimenter la table Neon lue par Power BI.

Sources :

- `src/modules/overdue/workspace.tsx`
- `src/modules/overdue/actions.ts`
- `src/modules/overdue/rules.ts`
- `src/modules/overdue/validation.ts`
- `src/modules/overdue/sync.ts`
- `src/lib/db/schema/overdue.ts`

<a id="source-03-analyse-fonctionnelle-metier-72-acteurs"></a>
#### 7.2 Acteurs

- `viewer` : consulte les factures, segments, historiques et synchronisation ;
- `editor` : synchronise, applique une règle ou saisit une date attendue, puis valide ;
- `admin` : mêmes droits que l'éditeur.

<a id="source-03-analyse-fonctionnelle-metier-73-écrans-et-actions"></a>
#### 7.3 Écrans et actions

L'écran comprend :

- KPI et tranches d'ancienneté du retard ;
- filtres de segment : À traiter, Traité, Toutes ;
- recherche ;
- sélection multiple ;
- date attendue modifiable ;
- règles de décalage ;
- synchronisation automatique ou manuelle ;
- historique par facture ;
- export Excel local.

<a id="source-03-analyse-fonctionnelle-metier-74-règles-visibles"></a>
#### 7.4 Règles visibles

- la règle locale par défaut ajoute 60 jours à l'échéance ;
- des décalages personnalisés sont acceptés sous forme entière entre 0 et 730 jours ;
- une date attendue ne peut pas être antérieure à la date de facture ;
- une facture est « Traitée » dès qu'une ligne existe dans l'historique de correction ;
- toute validation vérifie une révision attendue pour détecter les conflits ;
- une modification est enregistrée avec l'acteur Entra ;
- les lignes valides sont écrites dans `overdue_payment_date` dans la même transaction ;
- cette table est un point d'intégration Power BI ;
- les modifications sont limitées à 2 000 lignes par appel selon le schéma Zod.

Sources :

- `src/modules/overdue/rules.ts`
- `src/modules/overdue/validation.ts`, fonction `validatePaymentDates`
- `src/modules/overdue/actions.ts`
- `src/modules/overdue/overdue-table.tsx`

<a id="source-03-analyse-fonctionnelle-metier-75-scénarios"></a>
#### 7.5 Scénarios

Nominal :

1. ouvrir le module ;
2. lancer ou attendre la synchronisation ;
3. filtrer les factures ;
4. sélectionner les lignes ;
5. appliquer une règle ou saisir une date ;
6. vérifier les alertes ;
7. valider ;
8. consulter l'historique.

Alternatives :

- resynchronisation complète ;
- reprise d'une synchronisation concurrente ;
- facture devenue soldée ou supprimée ;
- conflit de révision ;
- simulation Pennylane locale uniquement en développement.

<a id="source-03-analyse-fonctionnelle-metier-76-sorties"></a>
#### 7.6 Sorties

- liste des factures et segments ;
- date attendue ;
- journal des changements ;
- lignes dans la table Power BI ;
- classeur Excel local.

<a id="source-03-analyse-fonctionnelle-metier-77-dépendances"></a>
#### 7.7 Dépendances

- Pennylane ;
- Neon ;
- Power BI ;
- fonctions horaires basées sur l'heure de Paris.

<a id="source-03-analyse-fonctionnelle-metier-78-limites"></a>
#### 7.8 Limites

- une publication SharePoint/Power BI ancienne est marquée dépréciée dans le schéma ;
- la synchro active doit être confirmée par l'environnement Pennylane réel ;
- aucun lancement interface ni appel Pennylane n'a été effectué.

**Préconditions principales :** société Pennylane configurée, facture encore échue et révision locale connue.

**Postconditions principales :** la date attendue est conservée, journalisée et reprise dans
`overdue_payment_date` pour Power BI.

<a id="source-03-analyse-fonctionnelle-metier-8-module-base-clients"></a>
### 8. Module Base clients

<a id="source-03-analyse-fonctionnelle-metier-81-objectif"></a>
#### 8.1 Objectif

Maintenir une base regroupant les clients finaux, les clients facturés, les lignes de facturation,
les alias, les codes, la TVA, les fréquences et les premières facturations.

Sources :

- `src/modules/clients/workspace.tsx`
- `src/modules/clients/actions.ts`
- `src/modules/clients/core/`
- `src/modules/clients/server/repository.ts`
- `src/lib/db/schema/clients.ts`
- `docs/base-clients.md`

<a id="source-03-analyse-fonctionnelle-metier-82-acteurs"></a>
#### 8.2 Acteurs

- `viewer` : consulte les fiches, lignes, rapprochements, historique et exports ;
- `editor` : crée/modifie/fusionne les fiches, les lignes et importe les données ;
- `admin` : mêmes droits que l'éditeur.

<a id="source-03-analyse-fonctionnelle-metier-83-onglets"></a>
#### 8.3 Onglets

- Lignes de facturation ;
- Clients finaux ;
- Clients facturés ;
- Rapprochement ;
- Import ;
- Historique.

<a id="source-03-analyse-fonctionnelle-metier-84-entrées"></a>
#### 8.4 Entrées

- noms normalisés, alias et dénominations légales ;
- trigrammes ;
- TVA, régime TVA, devise, délai de paiement ;
- pays, ville, notes ;
- code long SU/PS, code projet, produit ;
- fréquence, première facturation, statut ;
- fichiers Excel d'import.

<a id="source-03-analyse-fonctionnelle-metier-85-sorties"></a>
#### 8.5 Sorties

- fiches client final ;
- fiches client facturé ;
- lignes de facturation ;
- liste des doublons, rapprochements et écarts ;
- fichier Excel ;
- journal des modifications.

<a id="source-03-analyse-fonctionnelle-metier-86-règles-visibles"></a>
#### 8.6 Règles visibles

- distingue explicitement client final et client facturé ;
- une ligne appartient à un client final ;
- une ligne peut définir un client facturé propre ;
- les alias sont normalisés par la fonction `norm` ;
- les clés alias sont uniques ;
- les noms ne doivent pas réécrire les versions MRR validées ;
- les lignes exposent les valeurs effectives et les points incomplets ;
- les modifications sont journalisées ;
- des tables legacy sont conservées en lecture seule pour migration/rappel.

<a id="source-03-analyse-fonctionnelle-metier-87-scénarios"></a>
#### 8.7 Scénarios

Nominal :

1. examiner les KPI ;
2. choisir un onglet ;
3. rechercher ou filtrer ;
4. ouvrir une fiche ;
5. compléter les informations ;
6. rapprocher les doublons ;
7. vérifier les lignes à compléter ;
8. exporter ou importer.

Alternatives :

- fusionner deux clients ;
- ajouter ou retirer un alias ;
- modifier plusieurs lignes ;
- importer une structure Excel ;
- construire la base depuis les sources disponibles.

Erreurs confirmées :

- clé dupliquée ;
- alias déjà affecté ;
- identifiant invalide ;
- données incomplètes ;
- conflit de mise à jour.

<a id="source-03-analyse-fonctionnelle-metier-88-dépendances"></a>
#### 8.8 Dépendances

- Fact_Revenue ;
- MRR ;
- facturation ;
- Pennylane ;
- historique legacy ;
- imports Excel.

**Préconditions principales :** utilisateur autorisé et identifiants uniques disponibles.

**Postconditions principales :** les fiches et lignes sont persistées, les alias sont indexés et
les modifications sont tracées dans le journal d'audit.

<a id="source-03-analyse-fonctionnelle-metier-9-module-sources-de-données"></a>
### 9. Module Sources de données

<a id="source-03-analyse-fonctionnelle-metier-91-objectif"></a>
#### 9.1 Objectif

Présenter l'état des connexions, actualiser l'instantané `Fact_Revenue` et exporter des tables Power BI.

Sources :

- `src/app/(app)/donnees/page.tsx`
- `src/modules/donnees/ui/powerbi-table-export.tsx`
- `src/components/shared/fact-revenue-refresh-button.tsx`
- `src/app/api/fact-revenue/route.ts`
- `src/app/api/powerbi/export/route.ts`

<a id="source-03-analyse-fonctionnelle-metier-92-acteurs"></a>
#### 9.2 Acteurs

- `viewer` : consulte l'état des connexions et lance les exports ;
- `editor` : actualise Fact_Revenue ;
- `admin` : mêmes droits que l'éditeur.

<a id="source-03-analyse-fonctionnelle-metier-93-actions"></a>
#### 9.3 Actions

- consultation de Microsoft Entra ;
- consultation de la configuration Power BI ;
- consultation du dernier instantané Fact_Revenue ;
- consultation de Pennylane ;
- consultation de la base locale/Neon ;
- actualisation Fact_Revenue ;
- export d'une table Power BI autorisée.

<a id="source-03-analyse-fonctionnelle-metier-94-règles-visibles"></a>
#### 9.4 Règles visibles

- l'actualisation est réservée aux éditeurs ;
- les exports utilisent un plan puis des partitions ;
- les classeurs sont générés côté navigateur ;
- les réponses longues utilisent NDJSON ;
- une table Power BI est autorisée uniquement si elle appartient à la liste blanche.

<a id="source-03-analyse-fonctionnelle-metier-95-limites"></a>
#### 9.5 Limites

- l'état « configuré » indique une présence de configuration, pas la réussite d'une connexion réelle ;
- aucun appel externe n'a été effectué ;
- les droits Power BI ne sont pas vérifiables hors du compte configuré.

**Préconditions principales :** utilisateur autorisé et configuration Microsoft/Power BI présente.

**Postconditions principales :** l'instantané est actualisé dans Neon/PGlite ou le classeur est
produit dans le navigateur, selon l'action.

<a id="source-03-analyse-fonctionnelle-metier-10-module-gestion-des-accès"></a>
### 10. Module Gestion des accès

<a id="source-03-analyse-fonctionnelle-metier-101-objectif"></a>
#### 10.1 Objectif

Attribuer, changer ou retirer les rôles des utilisateurs Opencell Finance.

Sources :

- `src/app/(app)/acces/page.tsx`
- `src/modules/admin/actions.ts`
- `src/modules/admin/ui/access-manager.tsx`
- `src/lib/db/schema/access.ts`

<a id="source-03-analyse-fonctionnelle-metier-102-acteur"></a>
#### 10.2 Acteur

Administrateur uniquement.

<a id="source-03-analyse-fonctionnelle-metier-103-actions"></a>
#### 10.3 Actions

- consulter les utilisateurs ;
- ajouter une adresse ;
- choisir `viewer`, `editor` ou `admin` ;
- changer le rôle d'un autre utilisateur ;
- révoquer un utilisateur ;
- vérifier les administrateurs verrouillés.

<a id="source-03-analyse-fonctionnelle-metier-104-règles-visibles"></a>
#### 10.4 Règles visibles

- l'utilisateur ne peut pas modifier son propre rôle ;
- l'utilisateur ne peut pas se révoquer ;
- les administrateurs définis dans `ADMIN_EMAILS` sont verrouillés ;
- un compte Microsoft sans ligne d'accès reçoit un rôle nul ;
- chaque changement écrit dans `audit_log`.

<a id="source-03-analyse-fonctionnelle-metier-105-exceptions"></a>
#### 10.5 Exceptions

- adresse invalide ;
- compte administrateur verrouillé ;
- tentative de modification propre ;
- utilisateur absent ;
- compte déjà configuré.

**Préconditions principales :** administrateur connecté et adresse d'utilisateur valide.

**Postconditions principales :** le rôle est persisté et audité ; une révocation prive immédiatement
l'adresse de son rôle applicatif dès sa prochaine résolution.

<a id="source-03-analyse-fonctionnelle-metier-11-module-prédiction-du-délai-de-règlement"></a>
### 11. Module Prédiction du délai de règlement

<a id="source-03-analyse-fonctionnelle-metier-111-objectif"></a>
#### 11.1 Objectif

Fournir une estimation des délais de paiement à partir de Fact_Revenue, de la facturation
prévisionnelle publiée et de l'historique de paiements qualifié.

Sources principales :

- `src/app/(app)/prediction/page.tsx`
- `src/modules/payment-prediction/ui/calculation-workspace.tsx`
- `src/modules/payment-prediction/calculation.ts`
- `src/app/api/prediction/calculate/route.ts`
- `src/modules/payment-prediction/database-source.ts`
- `src/modules/payment-prediction/config.ts`
- `src/modules/payment-prediction/ui/access.ts`

<a id="source-03-analyse-fonctionnelle-metier-112-acteurs"></a>
#### 11.2 Acteurs

- `viewer` : consultation uniquement ;
- `editor` : peut lancer le calcul rapide ;
- `admin` : droits éditeur, plus accès technique aux fonctions T15 protégées.

<a id="source-03-analyse-fonctionnelle-metier-113-parcours-actif-dans-la-page"></a>
#### 11.3 Parcours actif dans la page

La page `/prediction` rend actuellement `ClientCalculationWorkspace`, pas le workspace durable
`PredictionWorkspace`. Le parcours actif permet :

- de lancer un calcul sans date d'arrêté ;
- d'obtenir automatiquement la dernière activité réelle ;
- d'afficher un rapport par client/catégorie ;
- d'exporter le rapport Excel ;
- d'afficher les méthodes utilisées ;
- d'afficher une date de clôture effective.

La réponse reste marquée `publicationAuthorized: false`.

<a id="source-03-analyse-fonctionnelle-metier-114-données-dentrée"></a>
#### 11.4 Données d'entrée

- date d'arrêté optionnelle ;
- instantané Fact_Revenue ;
- facturation prévisionnelle publiée ;
- paiements historiques qualifiés.

<a id="source-03-analyse-fonctionnelle-metier-115-résultats"></a>
#### 11.5 Résultats

- délai médian global ;
- délai par client/catégorie ;
- méthode de routage ;
- intervalle éventuel ;
- nombre de paiements ;
- raison du repli ;
- export Excel.

<a id="source-03-analyse-fonctionnelle-metier-116-règles-visibles"></a>
#### 11.6 Règles visibles

- sans date, la clôture est la dernière facture ou activité réelle disponible ;
- les lignes prévisionnelles doivent être postérieures à la clôture ;
- les paiements qualifiés sont limités à la date d'arrêté ;
- l'historique sans paiement qualifié bloque le calcul ;
- le routage peut sélectionner une médiane client, catégorie ou globale ;
- Cox peut être proposé dans certaines conditions d'évolution ;
- la réponse n'autorise pas la publication ;
- les erreurs liées à l'absence de factures, au manque de facturation publiée ou à une source modifiée
  sont traduites en messages utilisateur.

<a id="source-03-analyse-fonctionnelle-metier-117-préconditions"></a>
#### 11.7 Préconditions

- utilisateur éditeur ;
- requête provenant de l'application ;
- instantané Fact_Revenue disponible ;
- facturation prévisionnelle publiée ;
- historique de paiements qualifié.

<a id="source-03-analyse-fonctionnelle-metier-118-postconditions"></a>
#### 11.8 Postconditions

- affiche un rapport local ou Excel ;
- ne publie aucune prédiction ;
- ne modifie pas les données historiques ;
- ne lance pas le worker durable.

<a id="source-03-analyse-fonctionnelle-metier-119-parcours-complet-gardé"></a>
#### 11.9 Parcours complet gardé

Le dépôt contient aussi un workspace durable avec jobs, archives, revue, export, suivi T15 et worker.
Ce parcours est distinct du calcul rapide actif :

- `PAYMENT_PREDICTION_ENABLED=false` par défaut ;
- `PAYMENT_PREDICTION_WORKSPACE_ENABLED=false` par défaut ;
- le worker refuse Vercel ;
- une base PostgreSQL partagée est exigée ;
- les configurations de modèle, règles, features, clés d'archives et manifestes doivent être fournies.

Ce parcours est donc **prévu mais non vérifié comme publié**. Il ne doit pas être présenté comme
une fonctionnalité opérationnelle disponible en production.

<a id="source-03-analyse-fonctionnelle-metier-1110-limites"></a>
#### 11.10 Limites

- les modèles statistiques détaillés sont hors périmètre de cette sous-tâche ;
- les notebooks constituent des travaux Data Science expérimentaux ;
- les résultats rapides ne constituent pas une publication ;
- la validité métier des seuils reste à confirmer.

<a id="source-03-analyse-fonctionnelle-metier-12-matrice-de-disponibilité"></a>
### 12. Matrice de disponibilité

| Module | État dans le code | Lecture | Modification | Dépendance principale |
| --- | --- | --- | --- | --- |
| MRR | Live | Viewer | Éditeur | Fact_Revenue / Neon |
| Facturation | Live | Viewer | Éditeur | MRR / clients / Fact_Revenue |
| Cut-off | Live | Viewer | Éditeur | Pennylane / Neon / Power BI |
| Retards | Live | Viewer | Éditeur | Pennylane / Neon / Power BI |
| Clients | Live | Viewer | Éditeur | Fact_Revenue / MRR / Pennylane |
| Sources de données | Live | Viewer | Éditeur | Power BI / Pennylane |
| Accès | Live | Admin uniquement | Admin | Base app_user |
| Prédiction rapide | Disponible sous éditeur | Viewer | Éditeur | Fact_Revenue / facturation publiée |
| Jobs prédictifs durable | Gardé / non activé par défaut | Selon config | Éditeur | PostgreSQL / worker / moteur |

<a id="source-03-analyse-fonctionnelle-metier-13-erreurs-transverses"></a>
### 13. Erreurs transverses

- session expirée ;
- rôle insuffisant ;
- origine HTTP refusée ;
- révision obsolète ;
- données absentes ;
- configuration externe manquante ;
- intégration externe indisponible ;
- fichier invalide ;
- JSON ou paramètres invalides ;
- limite de taille ou durée ;
- opération concurrente.

Les messages sont gérés localement dans les actions et les routes. Aucun mécanisme global d'incident
ou de ticket utilisateur n'est identifié dans l'application.

<a id="source-03-analyse-fonctionnelle-metier-14-sources-examinées"></a>
### 14. Sources examinées

- `src/modules/registry.ts`
- `src/app/(app)/`
- `src/modules/mrr/`
- `src/modules/billing/`
- `src/modules/cutoff/`
- `src/modules/overdue/`
- `src/modules/clients/`
- `src/modules/donnees/`
- `src/modules/admin/`
- `src/modules/payment-prediction/`
- `src/lib/db/schema/`
- `src/i18n/messages/fr/`
- `docs/base-clients.md`
- `docs/cutoff-pca-fae.md`
- `docs/mrr-mouvements.md`
- `docs/retards-powerbi.md`
- `docs/facturation-powerbi.md`

<a id="source-03-analyse-fonctionnelle-metier-15-contrôles-de-complétude"></a>
### 15. Contrôles de complétude

| Attendu de la sous-tâche 3 | Résultat du contrôle | Statut |
| --- | --- | --- |
| Objectif et périmètre de chaque module | Huit sections correspondant aux modules du registre | Confirmé |
| Acteurs et profils concernés | Rôles `viewer`, `editor`, `admin` rapprochés des gardes serveur | Confirmé |
| Inventaire des écrans, pages, actions et fonctionnalités | Pages, workspaces, onglets et actions principales identifiés | Confirmé |
| Entrées, sorties et états | Entrées, sorties et états persistés ou affichés décrits | Confirmé |
| Scénarios nominaux | Parcours principal décrit pour chaque module | Confirmé |
| Scénarios alternatifs et exceptions | Imports, reprises, conflits, fichiers invalides et sources indisponibles relevés | Confirmé |
| Validations et règles de gestion | Règles vérifiées dans les actions, moteurs et schémas | Confirmé |
| Préconditions et postconditions | Pré/postconditions ajoutées aux sections métier principales | Confirmé |
| Dépendances entre modules | MRR, facturation, cut-off, retards, clients et données reliés | Confirmé |
| Fonctions disponibles, partielles ou non vérifiées | Live, rapide prédictif et parcours prédictif gardé distingués | Confirmé |
| Sources traçables | Chemins de fichiers indiqués dans chaque module | Confirmé |
| Aucune règle inventée | Les règles proviennent du code ou sont clairement marquées à confirmer | Confirmé |
| Interface observée | Aucun lancement navigateur pendant cette sous-tâche | Non vérifié |
| Services externes testés | Aucun appel Pennylane, Power BI, Microsoft ou Neon effectué | Non vérifié |

<a id="source-03-analyse-fonctionnelle-metier-16-anomalies-et-points-restant-à-confirmer"></a>
### 16. Anomalies et points restant à confirmer

<a id="source-03-analyse-fonctionnelle-metier-confirmations-requises-auprès-du-métier"></a>
#### Confirmations requises auprès du métier

- signification comptable détaillée des écritures PCA, FAE et AAE ;
- seuils exacts de validation et de complétude de facturation ;
- politiques de retards, tranches d'ancienneté et dates de règlement ;
- signification opérationnelle des scénarios MRR et des méthodes de prédiction ;
- procédure de validation des exports et publications ;
- règles métier propres aux avoirs, prestations professionnelles et révisions.

<a id="source-03-analyse-fonctionnelle-metier-non-vérifiable-sans-environnement"></a>
#### Non vérifiable sans environnement

- réussite réelle d'une connexion Entra, Pennylane, Power BI ou Neon ;
- présence effective des données dans les bases configurées ;
- comportement réel des imports Excel avec des jeux métier confidentiels ;
- fonctionnement des publications en environnement autorisé ;
- disponibilité effective du worker prédictif en production ;
- procédures humaines de sauvegarde, restauration, assistance et escalade.

<a id="source-03-analyse-fonctionnelle-metier-anomalies-documentaires-à-surveiller"></a>
#### Anomalies documentaires à surveiller

- le nombre de modules de navigation est aligné avec le registre : huit entrées au total ;
- aucune entrée `soon` n'est actuellement enregistrée dans `src/modules/registry.ts` ;
- le module prédiction est enregistré comme `live` mais son parcours durable reste protégé par des gardes ;
- les anciennes données ou publications de retards marquées dépréciées ne doivent pas être décrites comme actives ;
- aucune capture d'interface n'a été produite : l'état « confirmé dans l'interface » reste non vérifié.

**Conclusion :** la sous-tâche 3 est substantielle et couvre les modules, acteurs, écrans, actions,
règles, scénarios, dépendances et limites définis par le guide. Les éléments non vérifiables sont
explicitement séparés des comportements confirmés dans le code.

<a id="source-03-analyse-fonctionnelle-metier-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Analyse fonctionnelle des modules et consolidation des parcours vérifiables. |


---

<a id="source-03-specifications-fonctionnelles-techniques-spécifications-fonctionnelles-techniques"></a>
## Spécifications fonctionnelles techniques

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date :** 7 décembre 2026  
**Statut :** spécifications dérivées du code et des livrables précédents

<a id="source-03-specifications-fonctionnelles-techniques-sommaire"></a>
### Sommaire

- [1. Objet](#source-03-specifications-fonctionnelles-techniques-1-objet)
- [2. Termes](#source-03-specifications-fonctionnelles-techniques-2-termes)
- [3. Exigences transverses](#source-03-specifications-fonctionnelles-techniques-3-exigences-transverses)
- [4. Module MRR](#source-03-specifications-fonctionnelles-techniques-4-module-mrr)
- [5. Module facturation](#source-03-specifications-fonctionnelles-techniques-5-module-facturation)
- [6. Module cut-off](#source-03-specifications-fonctionnelles-techniques-6-module-cut-off)
- [7. Module retards](#source-03-specifications-fonctionnelles-techniques-7-module-retards)
- [8. Module clients](#source-03-specifications-fonctionnelles-techniques-8-module-clients)
- [9. Sources de données](#source-03-specifications-fonctionnelles-techniques-9-sources-de-données)
- [10. Gestion des accès](#source-03-specifications-fonctionnelles-techniques-10-gestion-des-accès)
- [11. Prédiction](#source-03-specifications-fonctionnelles-techniques-11-prédiction)
- [12. Exigences techniques non fonctionnelles](#source-03-specifications-fonctionnelles-techniques-12-exigences-techniques-non-fonctionnelles)
- [13. Interfaces, états et erreurs](#source-03-specifications-fonctionnelles-techniques-13-interfaces-états-et-erreurs)
- [14. Références](#source-03-specifications-fonctionnelles-techniques-14-références)
- [15. Historique](#source-03-specifications-fonctionnelles-techniques-15-historique)

<a id="source-03-specifications-fonctionnelles-techniques-1-objet"></a>
### 1. Objet

Ce document consolide les exigences fonctionnelles et techniques réellement observables
dans l'application. Une exigence n'est pas une promesse : elle reste marquée selon sa
preuve dans le code.

<a id="source-03-specifications-fonctionnelles-techniques-2-termes"></a>
### 2. Termes

- **Confirmé** : implémenté dans une page, une action, une route ou un moteur ;
- **Garde** : implémentation présente mais bloquée par la configuration ;
- **Non vérifié** : comportement non observé sans environnement ou interface.

<a id="source-03-specifications-fonctionnelles-techniques-3-exigences-transverses"></a>
### 3. Exigences transverses

| ID | Exigence |
| --- | --- |
| TR-01 | Toute page applicative est protégée par une session Microsoft Entra ou le bypass local. |
| TR-02 | Les opérations serveur doivent vérifier `viewer`, `editor` ou `admin`. |
| TR-03 | Les comptes sans rôle ne disposent d'aucun accès métier. |
| TR-04 | Les montants comptables utilisent `Decimal` et l'arrondi demi loin de zéro. |
| TR-05 | Les dates métier sont des chaînes ISO sans calcul avec des heures locales. |
| TR-06 | Les données applicatives utilisent Neon en production et PGlite sans `DATABASE_URL`. |
| TR-07 | Les opérations longues utilisent des lots bornés ou des curseurs de reprise. |
| TR-08 | Les changements métier doivent conserver l'acteur Entra dans les journaux concernés. |

Sources : `src/lib/core/money.ts`, `src/lib/core/dates.ts`, `src/lib/server/session.ts`,
`src/lib/db/index.ts`, `src/modules/`.

<a id="source-03-specifications-fonctionnelles-techniques-4-module-mrr"></a>
### 4. Module MRR

| ID | Exigence | Statut |
| --- | --- | --- |
| MRR-01 | Lister les familles et versions. | Confirmé |
| MRR-02 | Créer une version vide, importée, depuis Fact_Revenue ou par copie. | Confirmé |
| MRR-03 | Maintenir les statuts DRAFT, VALIDATED, ARCHIVED. | Confirmé |
| MRR-04 | Vérifier la révision avant modification concurrente. | Confirmé |
| MRR-05 | Gérer les mouvements, niveaux MRR, scénarios et PS. | Confirmé |
| MRR-06 | Protéger les mois réels ≤ clôture contre les éditions MRR directes. | Confirmé |
| MRR-07 | Bloquer une validation si les contrôles bloquants échouent. | Confirmé |
| MRR-08 | Exporter un classeur MRR côté navigateur. | Confirmé |
| MRR-09 | Transmettre une version validée au module facturation. | Confirmé |

Sources : `src/modules/mrr/`, `src/lib/db/schema/mrr.ts`.

<a id="source-03-specifications-fonctionnelles-techniques-5-module-facturation"></a>
### 5. Module facturation

| ID | Exigence | Statut |
| --- | --- | --- |
| FAC-01 | Charger une version MRR validée ou un fichier compatible. | Confirmé |
| FAC-02 | Exiger un mois de clôture valide. | Confirmé |
| FAC-03 | Calculer les scénarios sélectionnés. | Confirmé |
| FAC-04 | Afficher les erreurs, avertissements, compléments et diagnostics. | Confirmé |
| FAC-05 | Permettre les modes de délai client, modèle ou global. | Confirmé |
| FAC-06 | Permettre le mode strict ou incomplet. | Confirmé |
| FAC-07 | Autoriser l'export Excel sans publier. | Confirmé |
| FAC-08 | Publier par blocs avec identifiant de run. | Confirmé |
| FAC-09 | Rendre une publication active pour son mois/scénario. | Confirmé |
| FAC-10 | Superseder la publication précédente lors du commit. | Confirmé |

Sources : `src/modules/billing/`, `src/lib/db/schema/billing.ts`.

<a id="source-03-specifications-fonctionnelles-techniques-6-module-cut-off"></a>
### 6. Module cut-off

| ID | Exigence | Statut |
| --- | --- | --- |
| CUTO-01 | Sélectionner une clôture et charger son brouillon. | Confirmé |
| CUTO-02 | Calculer les valeurs PCA et l'équilibre HT/PCA. | Confirmé |
| CUTO-03 | Calculer TVA/TTC pour FAE et AAE. | Confirmé |
| CUTO-04 | Valider les comptes, dates, montants et doublons. | Confirmé |
| CUTO-05 | Bloquer les exports d'écritures déséquilibrées. | Confirmé |
| CUTO-06 | Extraire PCA par lots depuis Pennylane. | Confirmé |
| CUTO-07 | Charger FAE depuis le grand livre ou une validation Neon. | Confirmé |
| CUTO-08 | Utiliser un registre d'idempotence pour les publications. | Confirmé |
| CUTO-09 | Interdire les écritures selon les garde-fous Pennylane. | Confirmé |
| CUTO-10 | Publier les accruals FAE actifs pour Power BI. | Confirmé |

Sources : `src/modules/cutoff/`, `src/lib/db/schema/cutoff.ts`.

<a id="source-03-specifications-fonctionnelles-techniques-7-module-retards"></a>
### 7. Module retards

| ID | Exigence | Statut |
| --- | --- | --- |
| RET-01 | Synchroniser les factures échues depuis Pennylane. | Confirmé |
| RET-02 | Afficher les segments À traiter, Traité et Toutes. | Confirmé |
| RET-03 | Appliquer une règle ou une date manuelle. | Confirmé |
| RET-04 | Refuser une date attendue antérieure à la facture. | Confirmé |
| RET-05 | Vérifier les révisions pour éviter les conflits. | Confirmé |
| RET-06 | Journaliser l'acteur, l'origine et la révision. | Confirmé |
| RET-07 | Écrire les lignes dans `overdue_payment_date`. | Confirmé |
| RET-08 | Exporter une liste Excel locale. | Confirmé |
| RET-09 | Éviter de présenter l'ancien SharePoint comme une publication active. | Confirmé |

Sources : `src/modules/overdue/`, `src/lib/db/schema/overdue.ts`.

<a id="source-03-specifications-fonctionnelles-techniques-8-module-clients"></a>
### 8. Module clients

| ID | Exigence | Statut |
| --- | --- | --- |
| CLI-01 | Distinguer client final, client facturé et ligne de facturation. | Confirmé |
| CLI-02 | Maintenir les noms normalisés et les alias uniques. | Confirmé |
| CLI-03 | Permettre la création, modification, fusion et suppression par les éditeurs. | Confirmé |
| CLI-04 | Supporter les lignes MRR et PS. | Confirmé |
| CLI-05 | Afficher les points incomplets et les doublons. | Confirmé |
| CLI-06 | Importer/exporter les données Excel dans le navigateur. | Confirmé |
| CLI-07 | Journaliser les modifications. | Confirmé |

Sources : `src/modules/clients/`, `src/lib/db/schema/clients.ts`.

<a id="source-03-specifications-fonctionnelles-techniques-9-sources-de-données"></a>
### 9. Sources de données

| ID | Exigence | Statut |
| --- | --- | --- |
| DAT-01 | Afficher l'état des connexions configurées. | Confirmé |
| DAT-02 | Actualiser Fact_Revenue depuis Power BI pour les éditeurs. | Confirmé |
| DAT-03 | Exporter les tables autorisées par plan/partition. | Confirmé |
| DAT-04 | Générer les classeurs côté navigateur. | Confirmé |
| DAT-05 | Séparer la base locale de la base Neon. | Confirmé |
| DAT-06 | Ne pas déclarer configuré comme disponible sans appel réel. | Confirmé |

Sources : `src/app/(app)/donnees/page.tsx`, `src/app/api/powerbi/`.

<a id="source-03-specifications-fonctionnelles-techniques-10-gestion-des-accès"></a>
### 10. Gestion des accès

| ID | Exigence | Statut |
| --- | --- | --- |
| ACC-01 | Réserver la page aux administrateurs. | Confirmé |
| ACC-02 | Proposer les rôles viewer, editor, admin. | Confirmé |
| ACC-03 | Interdire l'auto-modification et l'autorevocation. | Confirmé |
| ACC-04 | Verrouiller les administrateurs configurés. | Confirmé |
| ACC-05 | Journaliser les changements d'accès. | Confirmé |

Sources : `src/modules/admin/`, `src/lib/server/access.ts`.

<a id="source-03-specifications-fonctionnelles-techniques-11-prédiction"></a>
### 11. Prédiction

| ID | Exigence | Statut |
| --- | --- | --- |
| PRE-01 | Lancer le calcul rapide pour un éditeur. | Confirmé |
| PRE-02 | Lire l'arrêté automatique ou explicite. | Confirmé |
| PRE-03 | Interdire toute publication rapide. | Confirmé |
| PRE-04 | Bloquer le backend durable si `PAYMENT_PREDICTION_ENABLED=false`. | Confirmé |
| PRE-05 | Bloquer le workspace durable si `WORKSPACE_ENABLED=false`. | Confirmé |
| PRE-06 | Exiger PostgreSQL partagé pour le worker. | Confirmé |
| PRE-07 | Garder les résultats avec `publicationAuthorized=false`. | Confirmé |

Sources : `src/app/api/prediction/`, `src/modules/payment-prediction/`.

<a id="source-03-specifications-fonctionnelles-techniques-12-exigences-techniques-non-fonctionnelles"></a>
### 12. Exigences techniques non fonctionnelles

| ID | Exigence | Statut |
| --- | --- | --- |
| NF-01 | TypeScript strict et Next.js typegen. | Confirmé |
| NF-02 | Vérification Biome. | Confirmé |
| NF-03 | Tests Vitest avec PGlite mémoire. | Confirmé |
| NF-04 | Build Next.js sur Node.js 22 en CI. | Confirmé |
| NF-05 | Limites de taille pour les imports et réponses. | Confirmé |
| NF-06 | Reprise des traitements longs. | Confirmé |
| NF-07 | Ne pas exposer les secrets dans les erreurs. | Confirmé |
| NF-08 | Aucun secret ne doit être commité. | Confirmé |

Sources : `package.json`, `vitest.config.mts`, `.github/workflows/validate.yml`, `next.config.ts`.

<a id="source-03-specifications-fonctionnelles-techniques-13-interfaces-états-et-erreurs"></a>
### 13. Interfaces, états et erreurs

Les principales erreurs confirmées sont :

- session expirée ;
- accès refusé ;
- origine refusée ;
- entrée invalide ;
- conflit de révision ;
- intégration non configurée ;
- source distante indisponible ;
- fichier Excel invalide ;
- donnée comptable invalide ;
- limite de taille ;
- timeout ou interruption.

Les messages détaillés sont gérés dans les actions/routes concernées.

<a id="source-03-specifications-fonctionnelles-techniques-14-références"></a>
### 14. Références

- [01_Presentation_Generale.md](./documentation_technique/01_Presentation_Generale.md)
- [02_Architecture_Software.md](./documentation_technique/02_Architecture_Software.md)
- [03_Analyse_Fonctionnelle_Metier.md](./documentation_technique/03_Analyse_Fonctionnelle_Metier.md)
- [04_Algorithmes_Traitements.md](./documentation_technique/04_Algorithmes_Traitements.md)
- [05_Modele_Donnees.md](./documentation_technique/05_Modele_Donnees.md)
- [07_API_Integrations.md](./documentation_technique/07_API_Integrations.md)

<a id="source-03-specifications-fonctionnelles-techniques-15-historique"></a>
### 15. Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Première spécification consolidée |


---

<a id="source-04-algorithmes-traitements-analyse-des-algorithmes-et-traitements"></a>
## Analyse des algorithmes et traitements

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 4 du guide d'exécution  
**Statut :** traitements vérifiés dans les fonctions TypeScript présentes
**Consolidation :** synthèse reprise dans [01_Presentation_Generale.md](./documentation_technique/01_Presentation_Generale.md)
et [03_Specifications_Fonctionnelles_Techniques.md](./documentation_technique/03_Specifications_Fonctionnelles_Techniques.md).

<a id="source-04-algorithmes-traitements-sommaire"></a>
### Sommaire

- [1. Objet](#source-04-algorithmes-traitements-1-objet)
- [2. Principes numériques communs](#source-04-algorithmes-traitements-2-principes-numériques-communs)
- [3. Classification des mouvements MRR](#source-04-algorithmes-traitements-3-classification-des-mouvements-mrr)
- [4. Calcul mensuel du scénario MRR](#source-04-algorithmes-traitements-4-calcul-mensuel-du-scénario-mrr)
- [5. Régime de facturation récurrente](#source-04-algorithmes-traitements-5-régime-de-facturation-récurrente)
- [6. Génération de facturation prévisionnelle](#source-04-algorithmes-traitements-6-génération-de-facturation-prévisionnelle)
- [7. Délais de paiement du référentiel](#source-04-algorithmes-traitements-7-délais-de-paiement-du-référentiel)
- [8. Calcul PCA](#source-04-algorithmes-traitements-8-calcul-pca)
- [9. Calcul FAE](#source-04-algorithmes-traitements-9-calcul-fae)
- [10. Calcul AAE](#source-04-algorithmes-traitements-10-calcul-aae)
- [11. Date attendue des factures en retard](#source-04-algorithmes-traitements-11-date-attendue-des-factures-en-retard)
- [12. Prédiction rapide du délai de règlement](#source-04-algorithmes-traitements-12-prédiction-rapide-du-délai-de-règlement)
- [13. Hypothèses, seuils et limites](#source-04-algorithmes-traitements-13-hypothèses-seuils-et-limites)
- [14. Contrôles de complétude](#source-04-algorithmes-traitements-14-contrôles-de-complétude)
- [15. Sources principales](#source-04-algorithmes-traitements-15-sources-principales)
- [Historique](#source-04-algorithmes-traitements-historique)

<a id="source-04-algorithmes-traitements-1-objet"></a>
### 1. Objet

Ce document reconstitue les principaux traitements techniques et les formules effectivement
implémentées dans Opencell Finance. Il distingue les règles de code, les exemples reproductibles,
les tests disponibles et les éléments encore non vérifiables.

Les nombres comptables sont représentés par `Decimal.js`. Les dates sont des chaînes ISO sans
fuseau. Aucun nombre JavaScript n'est utilisé comme source du calcul comptable.

<a id="source-04-algorithmes-traitements-2-principes-numériques-communs"></a>
### 2. Principes numériques communs

<a id="source-04-algorithmes-traitements-21-montants"></a>
#### 2.1 Montants

L'application utilise `Decimal.js` avec précision 40 et arrondi `ROUND_HALF_UP`.

Sources :

- `src/lib/core/money.ts`, fonctions `toDecimal`, `roundMoney`, `sum`
- `src/lib/core/money.ts`, constante `D`

Règle d'arrondi :

```text
rounded = Decimal(value).toDecimalPlaces(2, ROUND_HALF_UP)
```

Exemple :

```text
roundMoney("127200") = 127200.00
roundMoney("2.345")  = 2.35
```

Les montants négatifs suivent la même règle loin de zéro : `-2.5` devient `-3`.

Cas particuliers :

- chaîne vide → montant nul dans les fonctions de lecture ;
- booléen → valeur invalide ;
- nombre non fini → valeur invalide ;
- virgule française → convertie en point ;
- séparateurs d'espace → supprimés ;
- montant comptable dans la base → chaîne `numeric` ou chaîne décimale ;
- conversion vers `number` réservée à l'affichage ou aux graphiques.

<a id="source-04-algorithmes-traitements-22-dates"></a>
#### 2.2 Dates

Les dates métier sont au format `YYYY-MM-DD` et les mois `YYYY-MM`.

Sources :

- `src/lib/core/dates.ts`
- `diffDays`, `addDays`, `monthRange`, `lastDay`

La différence de jours utilise des jours calendaires depuis 1970-01-01 :

```text
diffDays(a, b) = epochDay(b) - epochDay(a)
```

Les mois sont parcourus arithmétiquement, sans Date locale. `addMonths` borne les dates à la fin
du mois lorsque `endOfMonth` est appelé.

<a id="source-04-algorithmes-traitements-3-classification-des-mouvements-mrr"></a>
### 3. Classification des mouvements MRR

<a id="source-04-algorithmes-traitements-31-objectif"></a>
#### 3.1 Objectif

Classifier la variation mensuelle d'un code projet pour chaque scénario en :

- New ;
- Reactivation ;
- Upsell ;
- Downsell ;
- Churn ;
- Carry-over ;
- No MRR.

Source : `src/modules/mrr/engine/codes.ts`.

<a id="source-04-algorithmes-traitements-32-entrées"></a>
#### 3.2 Entrées

Pour chaque code projet, scénario et mois :

- MRR agrégé du code ;
- MRR du même code au mois précédent ;
- mois courant ;
- premier mois d'apparition du code ;
- code, nom de projet et lignes du code.

<a id="source-04-algorithmes-traitements-33-formules"></a>
#### 3.3 Formules

```text
delta = MRR - PrevMRR
firstPeriod = premier mois où MRR > 0
isNewYear = année(mois) = année(firstPeriod)
```

Règle prioritaire :

1. si `isNewYear && MRR > 0` : New ;
2. si `MRR = 0 && PrevMRR > 0` : Churn ;
3. si `MRR > 0 && PrevMRR = 0 && !isNewYear` : Reactivation ;
4. si `delta > 0 && PrevMRR > 0` : Upsell ;
5. si `delta < 0 && MRR > 0` : Downsell ;
6. si `delta = 0 && PrevMRR > 0` : Carry-over ;
7. si `MRR = 0 && PrevMRR = 0` : No MRR ;
8. sinon : Downsell.

Source exacte : `classifyDax()` dans `src/modules/mrr/engine/codes.ts`.

<a id="source-04-algorithmes-traitements-34-agrégation"></a>
#### 3.4 Agrégation

Toutes les lignes ayant le même code normalisé sont agrégées mois par mois.
La normalisation ignore la casse, les espaces et les accents.

```text
MRR(code, mois) = Σ MRR(ligne, mois)
```

Le premier mois de l'horizon est considéré comme ouverture :

- MRR actif au mois d'ouverture → Carry-over ;
- MRR nul au mois d'ouverture → No MRR ;
- aucun mouvement historique n'est inventé.

<a id="source-04-algorithmes-traitements-35-identité-mensuelle"></a>
#### 3.5 Identité mensuelle

```text
Ouverture
+ New
+ Reactivation
+ Upsell
+ Downsell
+ Churn
= Clôture
```

Les écarts doivent s'annuler au centime près. Les fonctions `statusSplit`, `realMovements` et
`scaleSplit` conservent cette identité sur les lignes et sous-catégories.

Sources :

- `src/modules/mrr/engine/scenario.ts`
- `src/modules/mrr/engine/codes.ts`

<a id="source-04-algorithmes-traitements-36-cas-particuliers"></a>
#### 3.6 Cas particuliers

- pendant l'année civile de création, toute variation est New, à la hausse comme à la baisse ;
- un code nul puis actif dans l'année suivante de création suit la règle Reactivation ;
- les reclassements internes entre lignes du même code sont séparés des mouvements réels ;
- les montants inférieurs au seuil EPS (`0.005`) ne constituent pas un mouvement significatif ;
- une série déjà active au premier mois de l'horizon ne reconstitue pas son historique.

<a id="source-04-algorithmes-traitements-37-tests-associés"></a>
#### 3.7 Tests associés

Des tests existent dans :

- `src/modules/mrr/engine/codes.test.ts`
- `src/modules/mrr/engine/calculate.test.ts`
- `src/modules/mrr/engine/scenario.test.ts`
- `src/modules/mrr/engine/edit-dax.test.ts`
- `src/modules/mrr/engine/edit-shift.test.ts`

Ces tests n'ont pas été exécutés dans cette sous-tâche.

<a id="source-04-algorithmes-traitements-4-calcul-mensuel-du-scénario-mrr"></a>
### 4. Calcul mensuel du scénario MRR

<a id="source-04-algorithmes-traitements-41-objectif"></a>
#### 4.1 Objectif

Produire les ponts mensuels, contributions de lignes, mouvements, KPI annuels et revenus
professionnels d'un scénario.

Source : `src/modules/mrr/engine/scenario.ts`.

<a id="source-04-algorithmes-traitements-42-entrées"></a>
#### 4.2 Entrées

- horizon de début et fin ;
- mois de clôture ;
- lignes MRR ;
- valeurs mensuelles ;
- lignes Professional Services ;
- liste des scénarios.

<a id="source-04-algorithmes-traitements-43-déroulement"></a>
#### 4.3 Déroulement

1. convertir l'horizon en liste de mois ISO ;
2. construire les séries par code projet ;
3. agréger les MRR mensuels ;
4. classifier les mouvements ;
5. ventiluer les écarts sur les lignes ;
6. calculer les mois du pont ;
7. calculer les contributions PS ;
8. produire les totaux annuels et les séries graphiques.

<a id="source-04-algorithmes-traitements-44-formule-du-pont"></a>
#### 4.4 Formule du pont

Pour chaque mois :

```text
bridgeGap =
    ouverture
  + New
  + Reactivation
  + Upsell
  + Downsell
  + Churn
  - clôture
```

L'implémentation vise `bridgeGap = 0`.

<a id="source-04-algorithmes-traitements-45-ventilation-entre-lignes"></a>
#### 4.5 Ventilation entre lignes

Un mouvement de code est ventilé en fonction de la contribution de chaque ligne.
Si l'écart net ne peut pas être affecté exactement à une ligne, la fonction répartit
les montants sur les lignes ayant le même signe puis conserve les écarts résiduels.

Cas particulier : en dehors d'un mouvement identifié, les écarts compensés sont rangés en
Upsell pour une hausse de ligne et Downsell pour une baisse.

<a id="source-04-algorithmes-traitements-46-exemple-synthétique"></a>
#### 4.6 Exemple synthétique

Code unique sur deux mois :

```text
janvier : MRR = 100
février : MRR = 150
```

Si le code apparaît en janvier dans son année de création :

```text
janvier = Carry-over au premier mois de l'horizon
février = New +50
```

Si janvier est la première activation hors historique, l'année de `firstPeriod` peut forcer
la classification New selon la règle du code.

<a id="source-04-algorithmes-traitements-5-régime-de-facturation-récurrente"></a>
### 5. Régime de facturation récurrente

<a id="source-04-algorithmes-traitements-51-objectif"></a>
#### 5.1 Objectif

Déterminer la périodicité et l'ancrage d'une ligne de facturation.

Sources :

- `src/modules/billing/engine/frequency.ts`
- `src/modules/billing/engine/forecast/engine.ts`

<a id="source-04-algorithmes-traitements-52-périodicités"></a>
#### 5.2 Périodicités

| Libellé normalisé | Nombre de mois |
| --- | --- |
| monthly | 1 |
| quarterly | 3 |
| semi annual / semiannual | 6 |
| annual / yearly | 12 |

La normalisation utilise `norm`, qui ignore notamment la casse et les espaces significatifs.

<a id="source-04-algorithmes-traitements-53-priorité-de-lancrage"></a>
#### 5.3 Priorité de l'ancrage

Pour une ligne non mensuelle :

1. date `Start date` du format MRR v6 ;
2. date déduite d'une facture Fact_Revenue si compatible avec la périodicité ;
3. date manuelle enregistrée ;
4. aucun régime exploitable si aucune période cohérente n'est disponible.

Pour une périodicité mensuelle, l'ancrage peut être nul.

<a id="source-04-algorithmes-traitements-54-ajout-de-mois-avec-ancrage"></a>
#### 5.4 Ajout de mois avec ancrage

```text
addMonthsToDate(date, count)
```

Cette fonction prend le jour de la date, avance de `count` mois puis borne au dernier jour
du mois cible.

Exemple :

```text
31/01/2026 + 1 mois = 28/02/2026
31/01/2026 + 2 mois = 31/03/2026
```

<a id="source-04-algorithmes-traitements-6-génération-de-facturation-prévisionnelle"></a>
### 6. Génération de facturation prévisionnelle

<a id="source-04-algorithmes-traitements-61-objectif"></a>
#### 6.1 Objectif

Produire les lignes de facturation prévues à partir d'un MRR, des factures Fact_Revenue,
des compléments manuels et des paramètres de clôture.

Sources :

- `src/modules/billing/engine/forecast/generate.ts`
- `src/modules/billing/engine/forecast/engine.ts`
- `src/modules/billing/engine/reference/invoice-reference.ts`

<a id="source-04-algorithmes-traitements-62-entrées"></a>
#### 6.2 Entrées

- source MRR ou classeur importé ;
- mois de clôture ;
- période de factures ;
- TVA ;
- délais de paiement ;
- scénarios ;
- mode strict ou incomplet ;
- compléments manuels ;
- horizon de sortie.

<a id="source-04-algorithmes-traitements-63-résolution-de-la-clôture"></a>
#### 6.3 Résolution de la clôture

Ordre :

1. valeur explicitement passée ;
2. mois de clôture lu dans la source ;
3. erreur si aucune clôture valide n'est connue.

Format accepté :

```text
YYYY-MM
```

Une clôture illisible produit `INVALID_CLOSING` ; une clôture absente produit `CLOSING_UNKNOWN`.

<a id="source-04-algorithmes-traitements-64-filtrage-des-scénarios"></a>
#### 6.4 Filtrage des scénarios

Les formats v6 et mrr_module utilisent les scénarios présents dans la source.
Les anciens formats peuvent utiliser les scénarios legacy BC, MC et WC.

<a id="source-04-algorithmes-traitements-65-sélection-des-lignes-publiées"></a>
#### 6.5 Sélection des lignes publiées

Mode HT/incomplet :

```text
READY ou INCOMPLETE
```

Mode strict :

```text
READY
```

Les lignes `BLOCKED` ou `NOT_DUE` ne sont pas publiées selon les règles du moteur.

<a id="source-04-algorithmes-traitements-66-calcul-du-montant-ht"></a>
#### 6.6 Calcul du montant HT

Le moteur utilise les montants réels mensuels, les mouvements récurrents et les Professional Services.
Pour une période intermédiaire, une hausse de MRR est facturée uniquement lorsque
`change > EPS`, avec `EPS = 0.005`.

```text
change = MRR(mois) - MRR(mois de début de période)
increaseFacturee = change > 0.005 ? change : 0
```

Une baisse en cours de période n'est pas remboursée par cette mécanique.

<a id="source-04-algorithmes-traitements-67-arrondi"></a>
#### 6.7 Arrondi

Chaque montant calculé est arrondi au centime avec `ROUND_HALF_UP` avant stockage ou export.

<a id="source-04-algorithmes-traitements-68-calcul-des-jours-de-facture"></a>
#### 6.8 Calcul des jours de facture

Pour les factures à mois réels, l'origine peut être :

- première facture Fact_Revenue ;
- ancrage MRR ;
- valeur manuelle ;
- périodicité ou date de service.

Le moteur conserve les sources dans la décision pour expliquer comment l'ancrage ou le reclassement
a été résolu.

<a id="source-04-algorithmes-traitements-69-tests-associés"></a>
#### 6.9 Tests associés

- `src/modules/billing/engine/forecast/engine.test.ts`
- `src/modules/billing/engine/forecast/generate.test.ts`
- `src/modules/billing/engine/reference/reclassify.test.ts`
- `src/modules/billing/engine/scenarios.test.ts`
- `src/modules/billing/engine/reader/read-mrr.test.ts`

Aucun test n'a été exécuté dans cette sous-tâche.

<a id="source-04-algorithmes-traitements-7-délais-de-paiement-du-référentiel"></a>
### 7. Délais de paiement du référentiel

<a id="source-04-algorithmes-traitements-71-objectif"></a>
#### 7.1 Objectif

Calculer les médianes de délai client, catégorie ou globale à partir des factures réelles,
pour la facturation prévisionnelle et le module de prédiction rapide.

Source : `src/modules/payment-prediction/calculation.ts`.

<a id="source-04-algorithmes-traitements-72-factures-admissibles"></a>
#### 7.2 Factures admissibles

Une facture historique est admissible si :

- la source est Legacy ou Pennylane ;
- elle possède un identifiant ;
- le client est renseigné ;
- le statut est Paid ;
- les dates de facture et de paiement sont ISO valides ;
- la facture est antérieure ou égale à la clôture ;
- le paiement est antérieur ou égal à la clôture ;
- le paiement n'est pas antérieur à la facture ;
- les lignes dupliquées ont une signature cohérente.

Durée :

```text
délai = diffDays(invoiceDate, datePaid)
```

<a id="source-04-algorithmes-traitements-73-médiane-numpy-compatible"></a>
#### 7.3 Médiane NumPy-compatible

La médiane et les quantiles utilisent une interpolation linéaire.

```text
position = (n - 1) * p
lowerIndex = floor(position)
fraction = position - lowerIndex
value = lower + (upper - lower) * fraction
```

Pour P25/P75 avec niveau 0,5 :

```text
p25 = quantile(values, 0.25)
p50 = quantile(values, 0.50)
p75 = quantile(values, 0.75)
```

<a id="source-04-algorithmes-traitements-74-routage"></a>
#### 7.4 Routage

Ordre pour le calcul rapide :

1. modèle Cox si les conditions d'évolution sont remplies ;
2. médiane client si au moins cinq paiements ;
3. médiane catégorie si au moins cinq observations ;
4. médiane globale.

Paramètres confirmés :

- minimum client : 5 paiements ;
- minimum catégorie : 5 observations ;
- évolution client : au moins 3 paiements sur les 365 jours précédents ;
- seuil d'évolution : au moins 7 jours d'écart absolu avec la médiane globale du client ;
- intervalle : P25 à P75.

<a id="source-04-algorithmes-traitements-75-exemple-synthétique"></a>
#### 7.5 Exemple synthétique

Pour les valeurs `[10, 20, 30, 40]` :

```text
p25 = 17.5
p50 = 25
p75 = 32.5
```

Pour moins de cinq paiements sur un client sans catégorie suffisante, le calcul repli sur la médiane
globale. Cette règle n'est pas une validation d'un modèle statistique final.

<a id="source-04-algorithmes-traitements-8-calcul-pca"></a>
### 8. Calcul PCA

<a id="source-04-algorithmes-traitements-81-objectif"></a>
#### 8.1 Objectif

Calculer pour une ligne de prestation le nombre de jours, la part déjà constatée et la part restant
en produits constatés d'avance.

Source : `src/modules/cutoff/pca/calc.ts`.

<a id="source-04-algorithmes-traitements-82-formules"></a>
#### 8.2 Formules

```text
jours = diffDays(dateDébut, dateFin) + 1
```

Jours écoulés à la clôture :

```text
si clôture < dateDébut : écoulés = 0
si clôture >= dateFin : écoulés = jours
sinon : écoulés = diffDays(dateDébut, clôture) + 1
```

Montants :

```text
CA P/L = roundMoney(montantHT * écoulés / jours)
PCA bilan = montantHT - CA P/L
Prorata = écoulés / jours à 4 décimales
```

Une seule division produit le CA P/L ; le PCA est obtenu par différence pour garantir

```text
CA P/L + PCA bilan = montantHT
```

au centime près.

<a id="source-04-algorithmes-traitements-83-exemple-vérifié-par-test"></a>
#### 8.3 Exemple vérifié par test

Entrée issue de `pca.test.ts` :

```text
montant HT = 127200
date début = 2025-12-01
date fin = 2026-11-30
clôture = 2026-08-31
```

Résultat :

```text
jours = 365
écoulés = 274
prorata = 0.7507
CA P/L = 95487.12
PCA bilan = 31712.88
```

<a id="source-04-algorithmes-traitements-84-cas-particuliers"></a>
#### 8.4 Cas particuliers

- date de fin avant date de début → valeurs nulles ;
- date de début postérieure à la clôture → écoulés 0 ;
- date de fin antérieure ou égale à la clôture → totalité du montant au P/L ;
- montant, date ou clôture invalide → valeurs calculées nulles ;
- les colonnes personnalisées sont conservées ;
- le recalcul est idempotent.

<a id="source-04-algorithmes-traitements-85-tests-associés"></a>
#### 8.5 Tests associés

- `src/modules/cutoff/pca/pca.test.ts`
- `src/modules/cutoff/pca/`
- `src/modules/cutoff/entry.test.ts`

Les tests portés depuis `legacy/tests/test_cutoff_pca.py` sont décrits comme références.
Ils n'ont pas été exécutés dans cette sous-tâche.

<a id="source-04-algorithmes-traitements-9-calcul-fae"></a>
### 9. Calcul FAE

<a id="source-04-algorithmes-traitements-91-objectif"></a>
#### 9.1 Objectif

Calculer TVA et TTC d'une facture à établir, puis contrôler son éligibilité.

Sources :

- `src/modules/cutoff/fae/calc.ts`
- `src/modules/cutoff/fae/validation.ts`

<a id="source-04-algorithmes-traitements-92-formules"></a>
#### 9.2 Formules

```text
TVA = roundMoney(montantHT * taux)
TTC = montantHT + TVA
```

Un taux saisi peut être exprimé :

- comme ratio (`0.20`) ;
- en pourcentage (`20`) ;
- avec signe pourcentage (`20 %`).

Dans tous les cas, le taux doit être compris entre 0 et 1 après conversion.

<a id="source-04-algorithmes-traitements-93-priorité-du-taux"></a>
#### 9.3 Priorité du taux

1. taux saisi ;
2. taux du client dérivé de Fact_Revenue ;
3. taux absent → TVA et TTC restent nuls.

Pour un nouveau client, un taux explicite est requis.

<a id="source-04-algorithmes-traitements-94-éligibilité"></a>
#### 9.4 Éligibilité

Une date de facturation anticipée postérieure à la clôture reste éligible :

```text
invoiceDate > closingDate => eligible
invoiceDate <= closingDate => exclue
```

Une date absente garde la ligne avec un avertissement.

<a id="source-04-algorithmes-traitements-95-validations"></a>
#### 9.5 Validations

Les validations FAE portent notamment sur :

- client obligatoire ;
- montant HT valide et positif ;
- compte de revenus autorisé ;
- taux saisi ou référentiel ;
- date de facturation anticipée ;
- dates début/fin ;
- cohérence entre période et clôture ;
- doublons.

Un taux saisi différent du référentiel est un avertissement dans l'application
courante, alors qu'il était bloquant dans l'ancienne application selon le commentaire
du code. Cette différence doit être validée avec le métier.

<a id="source-04-algorithmes-traitements-96-tests-associés"></a>
#### 9.6 Tests associés

- `src/modules/cutoff/fae/fae.test.ts`
- `src/modules/cutoff/fae/accrual-powerbi.test.ts`
- `src/modules/cutoff/fae/neon-rows.test.ts`

<a id="source-04-algorithmes-traitements-10-calcul-aae"></a>
### 10. Calcul AAE

<a id="source-04-algorithmes-traitements-101-objectif"></a>
#### 10.1 Objectif

Calculer TVA et TTC d'un avoir à établir avec les mêmes règles d'arrondi que la FAE.

Source : `src/modules/cutoff/aae/calc.ts`.

<a id="source-04-algorithmes-traitements-102-formules"></a>
#### 10.2 Formules

```text
taux = taux saisi OU taux Fact_Revenue
TVA = roundMoney(montantHT * taux)
TTC = montantHT + TVA
```

Contrairement à la FAE, un nouveau client AAE doit fournir son taux : aucune TVA n'est inventée.

<a id="source-04-algorithmes-traitements-103-cas-particuliers"></a>
#### 10.3 Cas particuliers

- taux illisible conservé dans la grille pour signaler l'erreur ;
- montant illisible ignoré dans les totaux ;
- TTC nul si HT ou taux absent ;
- contrôle `TTC = HT + TVA`.

<a id="source-04-algorithmes-traitements-104-tests-associés"></a>
#### 10.4 Tests associés

- `src/modules/cutoff/aae/aae.test.ts`

<a id="source-04-algorithmes-traitements-11-date-attendue-des-factures-en-retard"></a>
### 11. Date attendue des factures en retard

<a id="source-04-algorithmes-traitements-111-objectif"></a>
#### 11.1 Objectif

Calculer une date de règlement attendue à partir de l'échéance contractuelle.

Source : `src/modules/overdue/rules.ts`.

<a id="source-04-algorithmes-traitements-112-formule"></a>
#### 11.2 Formule

```text
dateAttendue = addDays(dueDate, days)
```

La règle locale par défaut est :

```text
days = 60
```

<a id="source-04-algorithmes-traitements-113-limites"></a>
#### 11.3 Limites

- `dueDate` doit être une date ISO valide ;
- `days` doit être un entier positif ou nul ;
- une date supérieure à `9999-12-31` est refusée ;
- un délai supérieur à 3 000 000 jours est refusé ;
- la date attendue ne peut pas être antérieure à la date de facture lors de la validation.

<a id="source-04-algorithmes-traitements-114-tranche-dancienneté"></a>
#### 11.4 Tranche d'ancienneté

Source : `agingBucket()` :

| Jours | Tranche |
| --- | --- |
| ≤ 30 | 0–30 |
| 31–60 | 31–60 |
| 61–90 | 61–90 |
| 91–180 | 91–180 |
| > 180 | > 180 |

Les libellés d'affichage doivent être pris dans `src/i18n/messages/fr/overdue.json`,
mais la comparaison elle-même utilise les bornes ci-dessus.

<a id="source-04-algorithmes-traitements-115-exemple"></a>
#### 11.5 Exemple

```text
dueDate = 2026-09-15
days = 60
dateAttendue = 2026-11-14
```

La validation de la date attendue écrit ensuite les lignes `overdue_payment_date`
dans une transaction.

<a id="source-04-algorithmes-traitements-12-prédiction-rapide-du-délai-de-règlement"></a>
### 12. Prédiction rapide du délai de règlement

<a id="source-04-algorithmes-traitements-121-objectif"></a>
#### 12.1 Objectif

Produire une estimation locale du délai de paiement à partir des paiements historiques qualifiés.
La sortie est marquée `publicationAuthorized: false`.

Sources :

- `src/modules/payment-prediction/calculation.ts`
- `src/modules/payment-prediction/client-report.ts`
- `src/app/api/prediction/calculate/route.ts`

<a id="source-04-algorithmes-traitements-122-prétraitement"></a>
#### 12.2 Prétraitement

1. valider la clôture ;
2. filtrer les factures Forecast postérieures à la clôture ;
3. regrouper les lignes historiques par source et numéro de facture ;
4. vérifier que les signatures paiement sont uniques ;
5. conserver uniquement les paiements observés avant la clôture ;
6. exclure les paiements antérieurs à la facture ;
7. calculer le délai en jours calendaires ;
8. classer les observations par client et catégorie.

Les montants et les dates futures de paiement ne sont pas utilisés comme prédicteurs.

<a id="source-04-algorithmes-traitements-123-méthode-cox"></a>
#### 12.3 Méthode Cox

Le calcul peut proposer Cox lorsque :

- le client a moins de cinq paiements ;
- au moins trois paiements récents sont disponibles dans les 365 jours ;
- l'écart absolu entre médiane récente et médiane historique du client atteint au moins sept jours.

La sortie Cox ne remplace pas les méthodes médianes sur tous les profils.

<a id="source-04-algorithmes-traitements-124-routage-final"></a>
#### 12.4 Routage final

```text
si COX admissible      -> COX
sinon si client >= 5   -> médiane client
sinon si catégorie >= 5 -> médiane catégorie
sinon                   -> médiane globale
```

La médiane est calculée en jours avec interpolation linéaire.

<a id="source-04-algorithmes-traitements-125-intervalle"></a>
#### 12.5 Intervalle

Pour chaque distribution :

```text
P25 = quantile(0.25)
P50 = quantile(0.50)
P75 = quantile(0.75)
```

Le niveau déclaré est `0.5`.

<a id="source-04-algorithmes-traitements-126-cas-particuliers"></a>
#### 12.6 Cas particuliers

- aucune ligne Forecast postérieure → aucune prédiction ;
- aucun paiement historique qualifié → erreur ;
- catégorie absente → repli global ;
- moins de cinq observations client/catégorie → repli ;
- une date future par rapport à la clôture exclut l'observation ;
- paiement antérieur à la facture exclut l'observation ;
- aucune publication n'est autorisée.

<a id="source-04-algorithmes-traitements-127-tests-associés"></a>
#### 12.7 Tests associés

- `src/modules/payment-prediction/calculation.test.ts`
- `src/modules/payment-prediction/calculation-route.test.ts`
- `src/modules/payment-prediction/client-report.test.ts`
- `src/modules/payment-prediction/cox-serving.test.ts`
- `src/modules/payment-prediction/database-source.test.ts`

Aucun test n'a été exécuté dans cette sous-tâche.

<a id="source-04-algorithmes-traitements-13-hypothèses-seuils-et-limites"></a>
### 13. Hypothèses, seuils et limites

- EPS MRR : 0.005 ;
- arrondi : centime, demi loin de zéro ;
- médiane client : 5 paiements ;
- médiane catégorie : 5 paiements ;
- évolution récente : 3 paiements sur 365 jours ;
- seuil d'évolution Cox : 7 jours ;
- intervalle client : P25/P75 ;
- retard local : échéance + 60 jours ;
- limite locale des retards : 3 000 000 jours ;
- limite PCA : période bornée par la date de clôture ;
- aucun modèle survie final n'est démontré comme validé dans cette sous-tâche ;
- les notebooks Data Science restent expérimentaux tant que leur validation métier n'est pas réalisée.

<a id="source-04-algorithmes-traitements-14-contrôles-de-complétude"></a>
### 14. Contrôles de complétude

| Attendu de la sous-tâche 4 | Résultat |
| --- | --- |
| Fonctions et classes de calcul identifiées | MRR, facturation, PCA, FAE, AAE, retards, prédiction |
| Entrées et sorties documentées | Champs et paramètres principaux décrits |
| Formules vérifiées dans l'implémentation | Montants, dates, PCA, TVA, médianes et routage |
| Prétraitements et valeurs manquantes | Dates invalides, montants invalides, doublons et absent de données |
| Hypothèses et seuils | Seuils MRR, délais, catégories et prédiction |
| Exemples reproductibles | Exemple PCA testé dans le dépôt et exemples synthétiques |
| Cas particuliers | Valeurs nulles, erreurs, filtres temporels et replis |
| Tests associés recensés | Fichiers Vitest cités sans résultat d'exécution |
| Limites et éléments non vérifiables | Interface, services externes et validation métier |

<a id="source-04-algorithmes-traitements-15-sources-principales"></a>
### 15. Sources principales

- `src/lib/core/money.ts`
- `src/lib/core/dates.ts`
- `src/modules/mrr/engine/codes.ts`
- `src/modules/mrr/engine/scenario.ts`
- `src/modules/billing/engine/forecast/generate.ts`
- `src/modules/billing/engine/forecast/engine.ts`
- `src/modules/billing/engine/reference/invoice-reference.ts`
- `src/modules/cutoff/pca/calc.ts`
- `src/modules/cutoff/fae/calc.ts`
- `src/modules/cutoff/fae/validation.ts`
- `src/modules/cutoff/aae/calc.ts`
- `src/modules/overdue/rules.ts`
- `src/modules/payment-prediction/calculation.ts`
- Tests Vitest associés dans les mêmes dossiers.

<a id="source-04-algorithmes-traitements-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Analyse des traitements et consolidation des formules vérifiées dans le code. |


---

<a id="source-05-modele-donnees-analyse-des-données-bases-et-intégrations"></a>
## Analyse des données, bases et intégrations

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 5 du guide d'exécution  
**Livrable complémentaire :** intégrations détaillées dans `07_API_Integrations.md`
**Consolidation :** synthèse reprise dans [01_Presentation_Generale.md](./documentation_technique/01_Presentation_Generale.md),
[06_Installation_Configuration.md](./documentation_technique/06_Installation_Configuration.md) et
[07_API_Integrations.md](./documentation_technique/07_API_Integrations.md).

<a id="source-05-modele-donnees-sommaire"></a>
### Sommaire

- [1. Objet](#source-05-modele-donnees-1-objet)
- [2. Sources de données](#source-05-modele-donnees-2-sources-de-données)
- [3. Accès à la base](#source-05-modele-donnees-3-accès-à-la-base)
- [4. Schéma global](#source-05-modele-donnees-4-schéma-global)
- [5. Tables communes](#source-05-modele-donnees-5-tables-communes)
- [6. Module MRR](#source-05-modele-donnees-6-module-mrr)
- [7. Module facturation](#source-05-modele-donnees-7-module-facturation)
- [8. Module clients](#source-05-modele-donnees-8-module-clients)
- [9. Module cut-off](#source-05-modele-donnees-9-module-cut-off)
- [10. Module retards](#source-05-modele-donnees-10-module-retards)
- [11. Factures Pennylane](#source-05-modele-donnees-11-factures-pennylane)
- [12. Module prédiction](#source-05-modele-donnees-12-module-prédiction)
- [13. Imports et formats](#source-05-modele-donnees-13-imports-et-formats)
- [14. Diagrammes](#source-05-modele-donnees-14-diagrammes)
- [15. Limites](#source-05-modele-donnees-15-limites)
- [16. Contrôles de complétude](#source-05-modele-donnees-16-contrôles-de-complétude)
- [Historique](#source-05-modele-donnees-historique)

<a id="source-05-modele-donnees-1-objet"></a>
### 1. Objet

Ce document décrit les sources de données, les schémas Drizzle, les principales tables,
leurs relations, leurs contraintes, les imports/exports et les flux de synchronisation
effectivement présents dans le dépôt.

Les structures sont distinguées comme suit :

- active dans le code ;
- vue destinée à Power BI ;
- lecture seule/migration ;
- dépréciée ou prévue pour suppression ;
- non vérifiée sans environnement de données.

<a id="source-05-modele-donnees-2-sources-de-données"></a>
### 2. Sources de données

<a id="source-05-modele-donnees-21-sources-internes"></a>
#### 2.1 Sources internes

| Source | Format / stockage | Usage principal |
| --- | --- | --- |
| Neon PostgreSQL | `DATABASE_URL`, Neon serverless | Base principale en production |
| PGlite | PostgreSQL embarqué `.pglite/` | Développement local |
| PGlite mémoire | `PGLITE_MEMORY=1` | Tests Vitest |
| Fichiers MRR Excel | `.xlsx`, `.xlsm`, lus dans le navigateur | Import MRR |
| Référentiel Excel legacy | Lecture historique/diagnostic | Ne doit pas remplacer le référentiel clients |
| JSON | APIs, configuration, archives | Entrées/sorties structurées |
| Export Excel | Généré côté navigateur | Base de facturation, MRR, retards, cut-off |

Sources :

- `src/lib/db/index.ts`
- `src/modules/billing/engine/reader/read-mrr.ts`
- `src/lib/excel/workbook.ts`
- `.env.example`

<a id="source-05-modele-donnees-22-sources-externes"></a>
#### 2.2 Sources externes

| Source | Transport | État vérifiable |
| --- | --- | --- |
| Microsoft Entra ID | OpenID Connect pour le SSO ; OAuth2 client credentials pour les appels serveur | Implémenté |
| Power BI | API REST `Execute Queries`, actualisation, exports | Implémenté |
| Pennylane API v2 | API HTTPS JSON avec curseurs | Implémenté |
| Microsoft Graph | Transport Microsoft disponible | Utilisation active non identifiée |

<a id="source-05-modele-donnees-3-accès-à-la-base"></a>
### 3. Accès à la base

Tout accès applicatif passe par `getDb()`.

<a id="source-05-modele-donnees-31-production"></a>
#### 3.1 Production

Avec `DATABASE_URL`, `getDb()` crée un pool Neon serverless et un objet Drizzle avec
le schéma central `src/lib/db/schema/`.

<a id="source-05-modele-donnees-32-développement"></a>
#### 3.2 Développement

Sans `DATABASE_URL`, PGlite utilise `.pglite/` ou une base mémoire.
Le schéma est synchronisé au premier accès. En production, les migrations du dossier
`drizzle/` sont appliquées avant le build.

Sources :

- `src/lib/db/index.ts`
- `drizzle.config.ts`
- `scripts/migrate.mjs`

<a id="source-05-modele-donnees-4-schéma-global"></a>
### 4. Schéma global

Le schéma central est `src/lib/db/schema/index.ts` et exporte les modules suivants :

- `access`
- `billing`
- `clients`
- `cutoff`
- `mrr`
- `overdue`
- `payment-prediction`
- `pennylane-invoices`
- `prediction-upload`
- `shared`

<a id="source-05-modele-donnees-5-tables-communes"></a>
### 5. Tables communes

<a id="source-05-modele-donnees-51-appuser"></a>
#### 5.1 `app_user`

Rôles autorisés et identité Entra.

Champs principaux :

- `email` : clé primaire ;
- `name` ;
- `role` ;
- `createdAt`, `createdBy`, `updatedAt`, `updatedBy`.

Source : `src/lib/db/schema/access.ts`.

Relation :

- adresse e-mail utilisée pour les garde-fous et les champs acteur ;
- aucune clé étrangère vers Entra ; Entra reste un système externe.

<a id="source-05-modele-donnees-52-auditlog"></a>
#### 5.2 `audit_log`

Journal append-only des actions.

Champs :

- `id`, `at`, `actor`, `module`, `action`, `entity`, `entityId`, `before`, `after`.

Source : `src/lib/db/schema/shared.ts`.

Les montants et données confidentiels ne doivent pas être copiés directement dans ce
document. Les détails avant/après sont stockés en JSON selon les modules.

<a id="source-05-modele-donnees-53-instantanés-factrevenue"></a>
#### 5.3 Instantanés Fact_Revenue

`fact_revenue_snapshot` décrit une extraction Power BI.

Champs principaux :

- identifiant, date d'extraction, auteur, dataset, nombre de lignes ;
- date de facture la plus récente ;
- présence MRR/Revenue MTD ;
- avertissements et statistiques.

`fact_revenue_line` contient une ligne par facture × ligne × séquence.

Clé primaire composée :

```text
(snapshotId, invoiceId, invoiceLineId, seq)
```

Relations :

- `fact_revenue_line.snapshotId -> fact_revenue_snapshot.id`

Champs notables :

- clients, codes, catégorie, TVA, dates ;
- montants HT, TVA, TTC ;
- devise ;
- statut ;
- période ;
- MRR ;
- Revenue MTD.

Source : `src/lib/db/schema/shared.ts`.

<a id="source-05-modele-donnees-54-appsetting"></a>
#### 5.4 `app_setting`

Paire clé/valeur JSON avec auteur et date de mise à jour.

Source : `src/lib/db/schema/shared.ts`.

<a id="source-05-modele-donnees-6-module-mrr"></a>
### 6. Module MRR

<a id="source-05-modele-donnees-61-tables-principales"></a>
#### 6.1 Tables principales

| Table | Rôle |
| --- | --- |
| `mrr` | Famille de versions pour un mois de clôture |
| `mrr_version` | Version DRAFT, VALIDATED ou ARCHIVED |
| `mrr_scenario` | Scénario d'une version |
| `mrr_line` | Ligne MRR par client/projet/produit |
| `mrr_value` | MRR mensuel d'une ligne |
| `mrr_ps_row` | Ligne Professional Services |
| `mrr_change` | Historique des modifications |
| `mrr_negative_ack` | Confirmation des MRR négatifs |

Source : `src/lib/db/schema/mrr.ts`.

<a id="source-05-modele-donnees-62-relations"></a>
#### 6.2 Relations

```text
mrr 1 -> * mrr_version
mrr_version 1 -> * mrr_scenario
mrr_scenario 1 -> * mrr_line
mrr_line 1 -> * mrr_value
mrr_scenario 1 -> * mrr_ps_row
mrr_version 1 -> * mrr_change
```

Clés uniques :

- numéro de version unique dans une famille ;
- code de scénario unique dans une version ;
- un MRR mensuel unique par ligne/mois ;
- index sur les versions, lignes et changements.

<a id="source-05-modele-donnees-63-contraintes-métier-visibles"></a>
#### 6.3 Contraintes métier visibles

- révision pour le verrouillage optimiste ;
- statut dans les valeurs DRAFT/VALIDATED/ARCHIVED selon le repository ;
- clôture propre nullable à la version ;
- provenance des données réelles ;
- numéro de ligne de PS et montants en `numeric`.

<a id="source-05-modele-donnees-64-instantané-prévisionnel"></a>
#### 6.4 Instantané prévisionnel

`fact_forecast_snapshot` et `fact_forecast_line` stockent uniquement les lignes prévisionnelles
de Fact_Revenue. Ils sont séparés de `fact_revenue_snapshot` pour éviter de mélanger réel
et prévisionnel.

Sources :

- `src/lib/db/schema/mrr.ts`
- `src/lib/integrations/powerbi/fact-forecast.ts`

<a id="source-05-modele-donnees-7-module-facturation"></a>
### 7. Module facturation

<a id="source-05-modele-donnees-71-tables"></a>
#### 7.1 Tables

| Table | Rôle |
| --- | --- |
| `billing_completion` | Compléments historiques du moteur |
| `billing_revenue_run` | Publication de lignes de facturation |
| `billing_revenue_line` | Une ligne par publication |
| `billing_revenue_active` | Vue active pour Power BI |

Source : `src/lib/db/schema/billing.ts`.

<a id="source-05-modele-donnees-72-relations"></a>
#### 7.2 Relations

```text
billing_revenue_run 1 -> * billing_revenue_line
billing_revenue_run.status = active | pending | superseded
```

Contraintes :

- clé unique `(runId, lineNo)` ;
- clé étrangère vers le run avec suppression en cascade ;
- index par mois/statut ;
- les identifiants de publication sont des UUID.

<a id="source-05-modele-donnees-73-vue-active"></a>
#### 7.3 Vue active

`billing_revenue_active` expose la dernière publication active par mois de clôture
et scénario. Elle contient les métadonnées du run et toutes les colonnes principales
de Revenue.

La vue est également une cible de la liste blanche Power BI.

<a id="source-05-modele-donnees-8-module-clients"></a>
### 8. Module clients

<a id="source-05-modele-donnees-81-modèle-actuel"></a>
#### 8.1 Modèle actuel

`billable_customer` représente l'entité facturée.

Champs principaux :

- nom, clé normalisée, dénomination légale ;
- statut, pays, ville, devise ;
- TVA, régime TVA ;
- délai de paiement ;
- identifiant Pennylane ;
- notes ;
- auteur et dates.

`end_customer` représente le client final.

Champs principaux :

- nom, clé normalisée, trigramme, groupe, pays ;
- statut ;
- client facturé principal ;
- notes et journalisation.

`billing_line` représente une ligne de facturation MRR ou PS.

Relations :

```text
billable_customer 1 -> * end_customer
billable_customer 1 -> * billing_line
end_customer 1 -> * billing_line
billable_customer 1 -> * billable_customer_alias
end_customer 1 -> * end_customer_alias
```

Contraintes :

- clés normalisées uniques ;
- alias uniques ;
- unique composite `(kind, lineKey)` ;
- codes longs indexés ;
- clés étrangères et politiques de suppression.

Sources :

- `src/lib/db/schema/clients.ts`
- `src/modules/clients/server/repository.ts`

<a id="source-05-modele-donnees-82-modèle-legacy"></a>
#### 8.2 Modèle legacy

Le modèle `customer`/`customer_alias`/`customer_billing_line` reste en lecture
pour la migration. Il est encore référencé par les vues de compatibilité.

Ce modèle ne doit pas être réécrit comme source principale. Le code décrit les
nouvelles tables comme la base cible.

<a id="source-05-modele-donnees-9-module-cut-off"></a>
### 9. Module cut-off

<a id="source-05-modele-donnees-91-tables"></a>
#### 9.1 Tables

| Table | Rôle |
| --- | --- |
| `cutoff_draft` | Brouillon PCA/FAE/AAE par mois |
| `pennylane_publication` | Idempotence des écritures Pennylane |
| `pennylane_read_cache` | Cache court des lectures |
| `cutoff_extraction_job` | État des extractions longues PCA |
| `fae_accrual` | Accruals FAE actifs ou superseded |

Source : `src/lib/db/schema/cutoff.ts`.

<a id="source-05-modele-donnees-92-contraintes"></a>
#### 9.2 Contraintes

`cutoff_draft` utilise `(action, month)` comme clé primaire et `revision` comme
verrou optimiste.

`pennylane_publication.scope` est la clé d'idempotence.

`fae_accrual` utilise un `validationId`, une révision de brouillon et un état
actif/superseded. Les lignes précédentes ne sont pas supprimées.

<a id="source-05-modele-donnees-93-point-dintégration-power-bi"></a>
#### 9.3 Point d'intégration Power BI

`fae_accrual_active` est une vue dont les lignes actives alimentent Power BI.
Elle expose notamment le client, le code long, les montants, la TVA, les dates
et la date de paiement prévue.

<a id="source-05-modele-donnees-10-module-retards"></a>
### 10. Module retards

<a id="source-05-modele-donnees-101-tables-actives"></a>
#### 10.1 Tables actives

| Table | Rôle |
| --- | --- |
| `overdue_invoice` | Factures échues impayées en miroir Pennylane |
| `overdue_sync_state` | Filigrane, statut et état de reprise |
| `overdue_correction` | Date attendue retenue par facture |
| `overdue_date_change` | Journal additif des changements |
| `overdue_payment_date` | Point d'intégration Power BI |

Source : `src/lib/db/schema/overdue.ts`.

<a id="source-05-modele-donnees-102-relations-et-clés"></a>
#### 10.2 Relations et clés

```text
overdue_invoice(companyId, invoiceId)
overdue_correction(companyId, invoiceId)
overdue_date_change(companyId, invoiceId)
overdue_payment_date(companyId, pennylaneInvoiceId, invoiceLineId)
```

Les révisions de correction empêchent deux validations concurrentes sur une même facture.
Les colonnes `companyId` / `invoiceId` permettent un rapprochement fonctionnel, mais le schéma
Drizzle ne déclare pas de clé étrangère entre `overdue_invoice`, `overdue_correction`,
`overdue_date_change` et `overdue_payment_date`. Les liens correspondants du diagramme sont donc
des liens applicatifs/logiques, pas des contraintes référentielles SQL.

<a id="source-05-modele-donnees-103-tables-dépréciées"></a>
#### 10.3 Tables dépréciées

Les tables suivantes sont décrites comme dépréciées :

- `overdueExtraction` ;
- `overduePublication` ;
- `overduePublicationLock`.

La table `overdue_extraction` reste visible en base potentielle mais n'est plus la
source de synchronisation. `overduePublication` et son verrou ont été remplacés par
`overdue_payment_date`.

<a id="source-05-modele-donnees-11-factures-pennylane"></a>
### 11. Factures Pennylane

<a id="source-05-modele-donnees-111-tables"></a>
#### 11.1 Tables

| Table | Rôle |
| --- | --- |
| `pennylaneInvoice` | En-têtes de factures |
| `pennylaneInvoiceLine` | Lignes de facture |
| `pennylaneInvoiceCategory` | Catégories analytiques |
| `pennylaneCustomer` | Clients Pennylane |
| `pennylaneInvoiceSync` | État de synchronisation |

Source : `src/lib/db/schema/pennylane-invoices.ts`.

<a id="source-05-modele-donnees-112-relations"></a>
#### 11.2 Relations

```text
(companyId, invoiceId) -> lignes
(companyId, invoiceId) -> catégories
(companyId, customerId) -> client
```

Les clés primaires sont doubles pour isoler les sociétés.

<a id="source-05-modele-donnees-113-champs-sensibles"></a>
#### 11.3 Champs sensibles

Les champs de montage incluent montants, TVA, dates, statuts, clients, identifiants
et réponses JSON brutes. Les secrets Pennylane ne sont pas stockés dans ces tables.

Les réponses brutes sont conservées dans `raw` pour les factures, lignes, catégories
et clients.

<a id="source-05-modele-donnees-114-synchronisation"></a>
#### 11.4 Synchronisation

Un run peut être :

- `incremental` depuis un filigrane ;
- `full` depuis toutes les factures ;
- `unfiltered` si Pennylane refuse le filtre.

Les étapes sont `list`, `changelog`, `lines`, `customers`, `done`.
Une reprise utilise `cursor`, `step` et un verrou optimiste.

Source : `src/lib/integrations/pennylane/invoice-sync.ts`.

<a id="source-05-modele-donnees-12-module-prédiction"></a>
### 12. Module prédiction

<a id="source-05-modele-donnees-121-tables-principales"></a>
#### 12.1 Tables principales

| Table | Rôle |
| --- | --- |
| `predictionRun` | Run préparé et son périmètre |
| `predictionJob` | File durable du worker |
| `predictionArchive` | Métadonnées d'archives chiffrées |
| `predictionArchiveChunk` | Blocs chiffrés |
| `predictionSnapshot` | Empreinte des sources |
| `predictionEvent` | Événements canoniques |
| `predictionEventScenario` | Événements par scénario |
| `predictionResult` | Résultats immuables |
| `predictionObservation` | Observations T15 |
| `predictionReview` | Revue humaine append-only |
| `predictionT15Register` | Registre T15 |
| `predictionT15Batch` | Lots de suivi T15 |
| `predictionT15Signature` | Signatures technique/métier |

Sources :

- `src/lib/db/schema/payment-prediction.ts`
- `src/lib/db/schema/prediction-upload.ts`

<a id="source-05-modele-donnees-122-contraintes"></a>
#### 12.2 Contraintes

- publication toujours interdite par contrainte (`publicationAuthorized = false`) ;
- rétention par défaut `MANUAL_HOLD` ;
- états de jobs bornés par une contrainte SQL ;
- progressions bornées ;
- tentatives bornées ;
- clés d'idempotence par périmètre ;
- suppressions restrictives pour les archives et résultats.
- `prediction_job.preparedRunId` est une clé étrangère nullable vers un run préparé ;
- `prediction_result` est identifié par `(runId, eventId, scenario)` et référence le scénario
  correspondant dans `prediction_event_scenario`.

Cette structure confirme que le parcours prédictif durable ne constitue pas une
publication active par défaut.

<a id="source-05-modele-donnees-13-imports-et-formats"></a>
### 13. Imports et formats

<a id="source-05-modele-donnees-131-import-mrr"></a>
#### 13.1 Import MRR

Formats acceptés :

- `.xlsx` ;
- `.xlsm`.

Limite confirmée :

- 30 Mo ;
- SHA-256 du classeur ;
- lecture par ExcelJS dans le navigateur ;
- erreurs converties en diagnostics, pas en exception silencieuse.

Source : `src/modules/billing/engine/reader/read-mrr.ts`.

<a id="source-05-modele-donnees-132-import-excel-clients"></a>
#### 13.2 Import Excel clients

Le module clients importe des feuilles ou fichiers via les composants Excel.
La lecture est réalisée dans le navigateur.

Sources :

- `src/modules/clients/ui/excel-io.ts`
- `src/modules/clients/ui/excel-panel.tsx`

<a id="source-05-modele-donnees-133-export"></a>
#### 13.3 Export

Les exports sont générés côté navigateur avec ExcelJS. Les exports Power BI sont
réalisés en requêtes paginées ou en NDJSON pour éviter les limites Vercel.

<a id="source-05-modele-donnees-14-diagrammes"></a>
### 14. Diagrammes

- MRR : `../diagrammes/donnees/01_modele_conceptuel.mmd`
- flux de données : `../diagrammes/donnees/02_flux_donnees.mmd`
- sync Pennylane : `../diagrammes/donnees/03_sync_pennylane.mmd`
- base clients : `../diagrammes/donnees/04_modele_clients.mmd`
- Fact_Revenue et publication de facturation : `../diagrammes/donnees/05_modele_revenus.mmd`
- retards : `../diagrammes/donnees/06_modele_retards.mmd`
- miroir Pennylane : `../diagrammes/donnees/07_modele_pennylane.mmd`
- prédiction durable : `../diagrammes/donnees/08_modele_prediction.mmd`

Les modèles sont séparés par domaine pour préserver leur lisibilité. Le diagramme des retards montre
des rapprochements applicatifs lorsque le schéma ne déclare pas de clé étrangère ; il ne décrit pas
des contraintes SQL implicites.

<a id="source-05-modele-donnees-15-limites"></a>
### 15. Limites

- aucune base de production n'a été interrogée ;
- aucun export réel n'a été exécuté ;
- aucune migration n'a été appliquée ;
- le contenu des jeux Excel privés n'a pas été consulté ;
- les enregistrements Power BI réels ne sont pas vérifiables ;
- les vues migrations doivent être contrôlées avec la base cible avant validation finale ;
- les tables dépréciées peuvent exister dans une base mais ne doivent pas être utilisées comme état actif.

<a id="source-05-modele-donnees-16-contrôles-de-complétude"></a>
### 16. Contrôles de complétude

| Attendu | Résultat |
| --- | --- |
| Sources de données | Neon, PGlite, Excel, JSON, Power BI et Pennylane identifiés |
| Schémas et migrations | Schéma central, fichiers de schéma et 24 migrations inventoriés |
| Tables et champs | Tables principales, champs, clés et types décrits |
| Contraintes | Clés primaires/composées, uniques, index, états et révisions relevés |
| Relations | Relations MRR, facturation, clients, Pennylane, retards et prédiction décrites |
| Imports | MRR `.xlsx/.xlsm`, imports clients et limites documentés |
| Exports | Excel navigateur, NDJSON, vues et exports Power BI documentés |
| Flux externes | Pennylane, Power BI, Entra et Graph distingués |
| Structures dépréciées | Retards, publications historiques et base clients legacy signalés |
| Structures non vérifiables | Production, jeux privés et migrations appliquées non interrogés |

<a id="source-05-modele-donnees-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Modèle de données consolidé après rapprochement des diagrammes et des schémas. |


---

<a id="source-06-installation-configuration-installation-et-configuration"></a>
## Installation et configuration

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date :** 7 décembre 2026  
**Terminal :** PowerShell ou terminal compatible sur Windows  
**Répertoire d'exécution :** racine du dépôt

<a id="source-06-installation-configuration-sommaire"></a>
### Sommaire

- [1. Prérequis confirmés](#source-06-installation-configuration-1-prérequis-confirmés)
- [2. Installation des dépendances](#source-06-installation-configuration-2-installation-des-dépendances)
- [3. Configuration locale](#source-06-installation-configuration-3-configuration-locale)
- [4. Initialisation locale](#source-06-installation-configuration-4-initialisation-locale)
- [5. Commandes vérifiées depuis les scripts](#source-06-installation-configuration-5-commandes-vérifiées-depuis-les-scripts)
- [6. Vérifications après installation](#source-06-installation-configuration-6-vérifications-après-installation)
- [7. Déploiement](#source-06-installation-configuration-7-déploiement)
- [8. Dépannage](#source-06-installation-configuration-8-dépannage)
- [9. Limites](#source-06-installation-configuration-9-limites)
- [10. Références](#source-06-installation-configuration-10-références)
- [11. Contrôles de complétude](#source-06-installation-configuration-11-contrôles-de-complétude)
- [Historique](#source-06-installation-configuration-historique)

<a id="source-06-installation-configuration-1-prérequis-confirmés"></a>
### 1. Prérequis confirmés

<a id="source-06-installation-configuration-application-web"></a>
#### Application Web

- Node.js 22 en CI ;
- pnpm 12.11.2, déclaré dans `package.json` ;
- Git ;
- navigateur récent ;
- accès réseau pour l'installation et les intégrations ;
- Neon PostgreSQL pour un environnement partagé ;
- PGlite suffit pour le développement/test local.

<a id="source-06-installation-configuration-optionnel"></a>
#### Optionnel

- compte Microsoft Entra configuré ;
- application Power BI ;
- société/token Pennylane ;
- environnement Python séparé pour les travaux Data Science ;
- worker séparé pour le module prédictif.

Lors de la sous-tâche 6, `node_modules` était absent et les commandes n'ont pas été exécutées comme
validation. Au contrôle final, ce répertoire est présent, mais aucune commande n'a été exécutée dans
cette sous-tâche ; sa présence ne vaut pas preuve de test ou de build.

<a id="source-06-installation-configuration-2-installation-des-dépendances"></a>
### 2. Installation des dépendances

Depuis la racine du dépôt :

```powershell
corepack enable
pnpm install --frozen-lockfile
```

Le gestionnaire attendu vient de `package.json`.
Ne pas lancer `pnpm db:generate` sur une branche de module : les migrations sont
gérées par l'intégrateur selon les règles du dépôt.

<a id="source-06-installation-configuration-3-configuration-locale"></a>
### 3. Configuration locale

Créer `.env.local` à partir de l'exemple :

```powershell
Copy-Item .env.example .env.local
```

Ne jamais copier de secret réel dans Git.

<a id="source-06-installation-configuration-base-de-données"></a>
#### Base de données

Sans `DATABASE_URL`, l'application utilise PGlite dans `.pglite/`.

Avec une base partagée :

- `DATABASE_URL` ;
- `DATABASE_URL_UNPOOLED` pour les migrations directes si disponible.

Le worker prédictif exige une base PostgreSQL partagée ; il refuse PGlite.

<a id="source-06-installation-configuration-authentification"></a>
#### Authentification

Variables :

- `AUTH_SECRET` ;
- `AUTH_MICROSOFT_ENTRA_ID_TENANT_ID` ou `TENANT_ID` ;
- `AUTH_MICROSOFT_ENTRA_ID_ID` ou `CLIENT_ID` ;
- `AUTH_MICROSOFT_ENTRA_ID_SECRET` ou `CLIENT_SECRET` ;
- `ADMIN_EMAILS`.

Le contournement local est :

- `AUTH_DEV_BYPASS=1`.

Il est inactif en production et sur Vercel.

L'URL de redirection Microsoft à déclarer est :

```text
https://<domaine>/api/auth/callback/microsoft-entra-id
```

<a id="source-06-installation-configuration-power-bi"></a>
#### Power BI

Variables :

- `POWERBI_WORKSPACE_ID` ;
- `POWERBI_DATASET_ID` ;
- `POWERBI_EXPORT_TOKEN`.

Les identifiants Microsoft applicatifs sont les mêmes `TENANT_ID`, `CLIENT_ID`
et `CLIENT_SECRET`.

`POWERBI_EXPORT_TOKEN` est vide par défaut : l'export HTTP est désactivé.

<a id="source-06-installation-configuration-pennylane"></a>
#### Pennylane

Variables :

- `PENNYLANE_ENV` ;
- `PENNYLANE_BASE_URL` ;
- `PENNYLANE_API_TOKEN` ;
- `PENNYLANE_COMPANY_ID` ;
- `PENNYLANE_READ_ONLY` ;
- `PENNYLANE_DRY_RUN` ;
- `PENNYLANE_ALLOW_PRODUCTION_WRITES` ;
- `CRON_SECRET`.

Valeurs par défaut documentées :

- environnement `sandbox` ;
- URL Pennylane API v2 par défaut ;
- lecture seule `true` ;
- simulation `true` ;
- écriture production interdite.

Ne jamais activer les écritures sans validation métier et technique.

<a id="source-06-installation-configuration-prédiction"></a>
#### Prédiction

Variables principales :

- `PAYMENT_PREDICTION_SCOPE_ID` ;
- `PAYMENT_PREDICTION_ENABLED` ;
- `PAYMENT_PREDICTION_WORKSPACE_ENABLED` ;
- `PAYMENT_PREDICTION_PILOT_MODE` ;
- `PAYMENT_PREDICTION_MODEL_VERSION` ;
- `PAYMENT_PREDICTION_RULES_VERSION` ;
- `PAYMENT_PREDICTION_FEATURE_VERSION` ;
- `PAYMENT_PREDICTION_MAX_ATTEMPTS` ;
- `PAYMENT_PREDICTION_CLIENT_DIRECTORY_JSON` ;
- `PAYMENT_PREDICTION_WORKER_ID` ;
- `PAYMENT_PREDICTION_WORKER_LEASE_SECONDS` ;
- `PAYMENT_PREDICTION_JOB_TIMEOUT_MS` ;
- `PAYMENT_PREDICTION_PYTHON` ;
- `PAYMENT_PREDICTION_ENGINE_DIRECTORY` ;
- `PAYMENT_PREDICTION_ENGINE_CWD` ;
- `PAYMENT_PREDICTION_ENGINE_TIMEOUT_MS` ;
- `PAYMENT_PREDICTION_SERVICE_URL` ;
- `PAYMENT_PREDICTION_SERVICE_TOKEN`.

Variables d'archives :

- `PAYMENT_PREDICTION_ARCHIVE_ACTIVE_KEY_ID` ;
- `PAYMENT_PREDICTION_ARCHIVE_KEYS_JSON`.

Variables de validation et de garde :

- `PAYMENT_PREDICTION_INT04_REAL_PARITY` ;
- `PAYMENT_PREDICTION_INT05_TARGET_SMOKE` ;
- `PAYMENT_PREDICTION_APPLICATION_TESTS` ;
- `PAYMENT_PREDICTION_TYPECHECK` ;
- `PAYMENT_PREDICTION_BUILD` ;
- `PAYMENT_PREDICTION_PYTHON_TESTS` ;
- `PAYMENT_PREDICTION_MIGRATION_PLAN_REVIEWED` ;
- `PAYMENT_PREDICTION_ROLLBACK_PLAN` ;
- `PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256`.

Variables de protocole T15 :

- `PAYMENT_PREDICTION_T15_PROTOCOL_JSON` ;
- `PAYMENT_PREDICTION_T15_PROTOCOL_SHA256`.

Ces valeurs sont privées côté serveur. Elles ne doivent pas être envoyées depuis le navigateur.

Les gardes par défaut désactivent le backend et le workspace. La page `/prediction`
utilise donc actuellement son calcul rapide selon les données disponibles, pas un parcours
durable publié.

<a id="source-06-installation-configuration-4-initialisation-locale"></a>
### 4. Initialisation locale

Sans base Neon :

```powershell
pnpm dev
```

PGlite reçoit automatiquement le schéma courant au premier accès. Le port Next.js est
généralement `http://localhost:3000`.

Dans le worktree isolé, exécuter depuis :

```text
C:\Projet_Analyse_Survie\Opencell_Finance.worktrees\travailler-dans-cette-dossier-c-projet-analyse-s
```

Sur Vercel, les migrations sont appliquées par `scripts/migrate.mjs`.

<a id="source-06-installation-configuration-5-commandes-vérifiées-depuis-les-scripts"></a>
### 5. Commandes vérifiées depuis les scripts

<a id="source-06-installation-configuration-développement"></a>
#### Développement

```powershell
pnpm dev
```

<a id="source-06-installation-configuration-lint"></a>
#### Lint

```powershell
pnpm lint
```

<a id="source-06-installation-configuration-formatage"></a>
#### Formatage

```powershell
pnpm format
```

<a id="source-06-installation-configuration-typescript"></a>
#### TypeScript

```powershell
pnpm typecheck
```

<a id="source-06-installation-configuration-tests"></a>
#### Tests

```powershell
pnpm test
```

Vitest exécute les tests sous `src/**/*.test.ts` et `src/**/*.test.tsx`,
avec PGlite mémoire.

<a id="source-06-installation-configuration-build"></a>
#### Build

```powershell
pnpm build
```

<a id="source-06-installation-configuration-serveur-construit"></a>
#### Serveur construit

```powershell
pnpm start
```

<a id="source-06-installation-configuration-base"></a>
#### Base

```powershell
pnpm db:migrate
pnpm db:studio
```

`pnpm db:generate` existe mais les migrations ne doivent pas être générées dans
une branche de module selon les instructions du projet.

<a id="source-06-installation-configuration-diagnostics"></a>
#### Diagnostics

```powershell
pnpm diagnose:fact-revenue
pnpm seed:versions
```

<a id="source-06-installation-configuration-worker-prédictif"></a>
#### Worker prédictif

```powershell
pnpm prediction:worker
```

Le worker refuse Vercel et exige PostgreSQL partagé.

<a id="source-06-installation-configuration-6-vérifications-après-installation"></a>
### 6. Vérifications après installation

1. ouvrir `http://localhost:3000` ;
2. vérifier la connexion ou le bypass local ;
3. vérifier la redirection vers `/facturation` ;
4. ouvrir une page MRR ;
5. vérifier le chargement du schéma PGlite ;
6. lancer `pnpm lint` ;
7. lancer `pnpm typecheck` ;
8. lancer `pnpm test` ;
9. lancer `pnpm build` ;
10. vérifier l'état des intégrations dans `/donnees`.

Ces vérifications ont été définies sans les exécuter dans le worktree examiné.

<a id="source-06-installation-configuration-7-déploiement"></a>
### 7. Déploiement

<a id="source-06-installation-configuration-ci-github"></a>
#### CI GitHub

Le workflow `validate.yml` utilise Node.js 22 puis exécute :

```text
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

<a id="source-06-installation-configuration-vercel"></a>
#### Vercel

`vercel.json` déclare :

- framework Next.js ;
- install avec `pnpm install --frozen-lockfile` ;
- build `node scripts/migrate.mjs && pnpm build` ;
- région `fra1` ;
- cron Pennylane toutes les 15 minutes.

Le workflow manuel `deploy-prod.yml` peut :

1. récupérer les variables Vercel ;
2. construire avec Vercel ;
3. migrer Neon ;
4. déployer un artefact préconstruit.

Les prévisualisations ignorent les migrations.

<a id="source-06-installation-configuration-mise-à-jour-de-la-base"></a>
#### Mise à jour de la base

Ne jamais supprimer ou remplacer la base sans sauvegarde.
Pour une migration ultérieure, vérifier une branche/sauvegarde Neon
avant toute migration destructrice.

<a id="source-06-installation-configuration-8-dépannage"></a>
### 8. Dépannage

| Symptôme | Vérification |
| --- | --- |
| Base absente sur Vercel | Vérifier `DATABASE_URL` et `DATABASE_URL_UNPOOLED` |
| Connexion refusée | Vérifier tenant, client, secret et rôle applicatif |
| Aucun accès | Vérifier `app_user` ou `ADMIN_EMAILS` |
| Power BI non configuré | Vérifier Microsoft, workspace et dataset |
| Pennylane non configuré | Vérifier token, société et garde-fous |
| Écriture Pennylane bloquée | Vérifier lecture seule, simulation et autorisation production |
| Worker prédictif bloqué | Vérifier PostgreSQL partagé, manifestes, clés et flags |
| Build bloqué | Exécuter lint, typecheck et test séparément |
| Schéma PGlite ancien | Supprimer uniquement le dossier `.pglite/` si les données locales peuvent être perdues |

La suppression de `.pglite/` est une opération locale destructrice. Elle ne doit être
faite qu'après confirmation que les données locales peuvent être perdues.

<a id="source-06-installation-configuration-9-limites"></a>
### 9. Limites

- aucune dépendance n'a été installée dans le worktree d'audit ;
- aucune commande d'installation ou de build n'a été exécutée ;
- aucune migration n'a été appliquée ;
- aucun secret n'a été ajouté ;
- aucune valeur de production n'a été consultée.

<a id="source-06-installation-configuration-10-références"></a>
### 10. Références

- `package.json`
- `.env.example`
- `next.config.ts`
- `drizzle.config.ts`
- `vercel.json`
- `.github/workflows/validate.yml`
- `.github/workflows/deploy-prod.yml`
- `docs/DEPLOIEMENT.md`

<a id="source-06-installation-configuration-11-contrôles-de-complétude"></a>
### 11. Contrôles de complétude

| Attendu | Résultat |
| --- | --- |
| Prérequis | Node, pnpm, navigateur, Neon/PGlite, services externes identifiés |
| Dépendances | Commande `pnpm install --frozen-lockfile` vérifiée dans les scripts |
| Configuration locale | `.env.local`, base, Entra, Power BI, Pennylane et prédiction décrits |
| Variables d'environnement | Noms et descriptions recensés sans valeur secrète |
| Initialisation | PGlite local, migrations production et worker distinct documentés |
| Commandes | dev, build, start, lint, format, typecheck, test, migrations et diagnostics vérifiés |
| Build et CI | Node 22, GitHub Actions, Vercel, région et cron décrits |
| Vérifications post-installation | Liste locale de dix contrôles fournie |
| Dépannage | Symptômes principaux et vérifications associées fournis |
| Historique documentaire | Version, date et périmètre présents |

<a id="source-06-installation-configuration-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Installation, configuration et commandes consolidées à partir des scripts du dépôt. |

**Conclusion des tâches 4 à 6 :**

- tâche 4 : les traitements et formules ont été rapprochés de leur implémentation ;
- tâche 5 : les structures de données, intégrations et endpoints ont été inventoriés ;
- tâche 6 : les documents de synthèse, spécifications et installation ont été consolidés ;
- aucune commande, migration, test, appel externe ou secret n'a été simulé comme réussi ;
- les éléments nécessitant l'environnement réel restent marqués non vérifiés.


---

<a id="source-07-api-integrations-analyse-des-api-et-intégrations"></a>
## Analyse des API et intégrations

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 5 du guide d'exécution
**Consolidation :** configuration d'exploitation reprise dans
[06_Installation_Configuration.md](./documentation_technique/06_Installation_Configuration.md).

<a id="source-07-api-integrations-sommaire"></a>
### Sommaire

- [1. Objectif](#source-07-api-integrations-1-objectif)
- [2. API internes Next.js](#source-07-api-integrations-2-api-internes-nextjs)
- [3. API Microsoft Entra](#source-07-api-integrations-3-api-microsoft-entra)
- [4. API Power BI](#source-07-api-integrations-4-api-power-bi)
- [5. API Pennylane](#source-07-api-integrations-5-api-pennylane)
- [6. Authentification des intégrations](#source-07-api-integrations-6-authentification-des-intégrations)
- [7. Reprises et reprises concurrentes](#source-07-api-integrations-7-reprises-et-reprises-concurrentes)
- [8. Erreurs et statuts](#source-07-api-integrations-8-erreurs-et-statuts)
- [9. Limites non vérifiées](#source-07-api-integrations-9-limites-non-vérifiées)
- [10. Contrôles de complétude](#source-07-api-integrations-10-contrôles-de-complétude)
- [Historique](#source-07-api-integrations-historique)

<a id="source-07-api-integrations-1-objectif"></a>
### 1. Objectif

Ce document inventorie les API internes, les API externes, les paramètres,
les formats de réponse, les mécanismes d'authentification, les reprises
et les erreurs vérifiables dans le code.

Aucun secret ni valeur personnelle n'est reproduit.

<a id="source-07-api-integrations-2-api-internes-nextjs"></a>
### 2. API internes Next.js

Toutes les routes API sont sous `src/app/api/`.

<a id="source-07-api-integrations-21-authentification"></a>
#### 2.1 Authentification

Route :

- `GET/POST /api/auth/[...nextauth]`

Implémentation :

- Handlers Auth.js ;
- fournisseur Microsoft Entra ;
- callback avec vérification du tenant ;
- session JWT 12 heures.

Source : `src/app/api/auth/[...nextauth]/route.ts`, `src/auth.config.ts`.

<a id="source-07-api-integrations-22-actualisation-factrevenue"></a>
#### 2.2 Actualisation Fact_Revenue

Route : `POST /api/fact-revenue`

Garde :

- utilisateur éditeur ;
- configuration Power BI ;
- limite `maxDuration = 300`.

Entrées : aucune charge utile.

Sortie : flux NDJSON `progress`, `done` ou `error`.

Effet :

- extrait `Fact_Revenue` ;
- stocke un instantané ;
- journalise l'auteur ;
- rafraîchit les avertissements MRR.

Source : `src/app/api/fact-revenue/route.ts`.

<a id="source-07-api-integrations-23-prévision-mrr"></a>
#### 2.3 Prévision MRR

Route : `POST /api/mrr/forecast`

Garde :

- utilisateur éditeur ;
- `maxDuration = 300`.

Entrée : aucun corps confirmé.

Sortie : JSON indiquant les lignes prévisionnelles extraites.

Source : `src/app/api/mrr/forecast/route.ts`.

<a id="source-07-api-integrations-24-extraction-pca"></a>
#### 2.4 Extraction PCA

Route :

- `POST /api/cutoff/pca`
- `GET /api/cutoff/pca`

POST :

- garde éditeur ;
- vérification de l'origine ;
- JSON Zod : mois, identifiant facultatif, fenêtre d'émission ;
- limite `maxDuration = 300`.

Effet :

- crée ou reprend un job de coupe ;
- avance un lot borne ;
- mémorise l'état serveur ;
- détecte les conflits d'extraction.

GET :

- garde utilisateur ;
- paramètres `id`, `offset` ;
- pagination de lignes par blocs de 500 ;
- réponse 404 si l'extraction n'existe pas ou appartient à une autre société.

Source : `src/app/api/cutoff/pca/route.ts`.

<a id="source-07-api-integrations-25-synchronisation-pennylane-des-factures"></a>
#### 2.5 Synchronisation Pennylane des factures

Routes :

- `GET /api/pennylane/invoices/sync`
- `POST /api/pennylane/invoices/sync`

GET planifié :

- exception à `requireUser` ;
- autorisé par `Authorization: Bearer CRON_SECRET` ;
- secret désactivé ou trop court → 503 ;
- secret invalide → 401 ;
- synchronisation incrémentale.

POST manuel :

- garde éditeur ;
- vérification de l'origine ;
- JSON facultatif `{ full: boolean }`;
- complète ou reprend une exécution.

Limite : `maxDuration = 300`, travail cible limité à 240 secondes.

Source : `src/app/api/pennylane/invoices/sync/route.ts`.

<a id="source-07-api-integrations-26-synchronisation-des-retards"></a>
#### 2.6 Synchronisation des retards

Route : `POST /api/overdue/sync`

Garde :

- éditeur ;
- origine identique ;
- JSON `{ full?, resume?, auto? }`.

Comportement :

- synchronisation par lots ;
- reprise par curseur ;
- conflit en cas d'avancée concurrente ;
- retour des compteurs et de la phase.

Limite : `maxDuration = 300`.

Source : `src/app/api/overdue/sync/route.ts`.

<a id="source-07-api-integrations-27-export-power-bi-depuis-lapplication"></a>
#### 2.7 Export Power BI depuis l'application

Route : `POST /api/powerbi/export`

Garde :

- utilisateur ;
- Zod ;
- liste blanche de tables ;
- `maxDuration = 300`.

Corps :

- étape `plan` : table ;
- étape `rows` : table, colonne de partition, partition.

Réponse :

- JSON pour le plan ;
- NDJSON pour les lignes ;
- classeur généré dans le navigateur.

Tables directes confirmées :

- `Fact_Revenue` ;
- `Fact_Revenue_Monthly`.

Source : `src/app/api/powerbi/export/route.ts`.

<a id="source-07-api-integrations-28-export-https-pour-power-bi"></a>
#### 2.8 Export HTTPS pour Power BI

Route : `GET /api/powerbi/data/[dataset]`

Exemption de session :

- jeton porteur `POWERBI_EXPORT_TOKEN` ;
- liste blanche de vues ;
- pagination `offset`, `limit`.

Réponse :

- JSON ;
- jusqu'à 5000 lignes par page ;
- marge de réponse limitée à 4 Mo.

Liste blanche confirmée :

- `billing_revenue_active` ;
- `overdue_payment_date` ;
- `overdue_correction` ;
- `fae_accrual` ;
- `end_customer` ;
- `billable_customer` ;
- `billing_line` ;
- `pennylane_invoice` ;
- `pennylane_customer` ;
- `customer_invoices`.

Source : `src/lib/integrations/powerbi/export.ts`.

<a id="source-07-api-integrations-29-actualisation-power-bi"></a>
#### 2.9 Actualisation Power BI

Routes :

- `POST /api/powerbi/refresh`
- `GET /api/powerbi/refresh`

POST :

- éditeur ;
- déclenche l'actualisation ;
- réponse HTTP 202 si acceptée ;
- journal d'audit best-effort.

GET :

- utilisateur ;
- retourne les derniers statuts connus.

Source : `src/app/api/powerbi/refresh/route.ts`.

<a id="source-07-api-integrations-210-prédiction-rapide"></a>
#### 2.10 Prédiction rapide

Route : `POST /api/prediction/calculate`

Garde :

- éditeur ;
- origine identique ;
- JSON strict limité à 4096 octets ;
- date d'arrêté ISO facultative.

Sortie :

- clôture effective ;
- rapport par client ;
- couverture des sources ;
- `publicationAuthorized: false`.

Source : `src/app/api/prediction/calculate/route.ts`.

<a id="source-07-api-integrations-211-jobs-prédictifs"></a>
#### 2.11 Jobs prédictifs

Routes confirmées :

- `POST /api/prediction/runs`
- `GET /api/prediction/runs/[runId]`
- `POST /api/prediction/runs/[runId]/cancel`
- `GET /api/prediction/runs/[runId]/results`
- `GET /api/prediction/runs/[runId]/export`
- `GET/POST /api/prediction/runs/[runId]/review`
- `GET /api/prediction/runs/[runId]/monitoring`
- `POST /api/prediction/runs/[runId]/monitoring/register`
- `POST /api/prediction/runs/[runId]/monitoring/reconcile`
- `POST /api/prediction/runs/[runId]/monitoring/sign`

Ces routes utilisent :

- rôles prédictifs ;
- périmètre privé ;
- UUID validés ;
- réponses sans cache ;
- garde d'origine pour les écritures ;
- corps bornés.

Le module est bloqué si `PAYMENT_PREDICTION_ENABLED=false`.
Les routes ne rendent pas la publication autorisée.

<a id="source-07-api-integrations-3-api-microsoft-entra"></a>
### 3. API Microsoft Entra

Microsoft Entra fournit :

- l'authentification utilisateur ;
- les jetons applicatifs client credentials ;
- les ressources Power BI et Microsoft Graph.

Auth locale :

- tenant vérifié ;
- session JWT ;
- identifiant utilisateur dans `token.sub`.

Authentification applicative :

- endpoint `/oauth2/v2.0/token` ;
- portée `${resource}/.default` ;
- jeton conservé en mémoire jusqu'à cinq minutes avant expiration.

Secrets utilisés :

- `TENANT_ID` ;
- `CLIENT_ID` ;
- `CLIENT_SECRET`.

Aucun secret n'est présent dans les messages d'erreur.

Source : `src/lib/integrations/microsoft/token.ts`.

<a id="source-07-api-integrations-4-api-power-bi"></a>
### 4. API Power BI

Base :

```text
https://api.powerbi.com/v1.0/myorg
```

Ressource Microsoft :

```text
https://analysis.windows.net/powerbi/api
```

Opérations confirmées :

- lister les datasets d'un groupe ;
- rechercher le dataset contenant `Fact_Revenue` ;
- exécuter DAX `Execute Queries` ;
- actualiser un dataset ;
- lire l'état d'actualisation.

Limites du code :

- 100 000 lignes ;
- 1 000 000 valeurs ;
- alerte de troncature au-delà de 12 Mo ;
- reprise en cas de 429/503 ;
- budget commun de reprise ;
- découpage des résultats.

Sources :

- `src/lib/integrations/powerbi/client.ts`
- `src/lib/integrations/powerbi/refresh.ts`
- `src/lib/integrations/powerbi/table-export.ts`

<a id="source-07-api-integrations-5-api-pennylane"></a>
### 5. API Pennylane

Base par défaut :

```text
https://app.pennylane.com/api/external/v2
```

Méthodes :

- `GET` pour la lecture ;
- `POST/PUT/PATCH` pour les écritures ;
- limite des écritures par garde-fous ;
- pagination par curseur ;
- limite par défaut de 100 éléments ;
- timeout 20 secondes ;
- deux reprises pour les GET sur 429/5xx.

Garde-fous :

- `PENNYLANE_READ_ONLY=true` bloque les écritures ;
- `PENNYLANE_DRY_RUN=true` bloque les écritures ;
- production nécessite `PENNYLANE_ALLOW_PRODUCTION_WRITES=true`.

<a id="source-07-api-integrations-51-endpoints-connus"></a>
#### 5.1 Endpoints connus

Factures :

- `GET /customer_invoices`
- `GET /customer_invoices/{id}/invoice_lines`
- `GET /customer_invoices/{id}/categories`
- `GET /customer_invoices/{id}/payments`
- `GET /changelogs/customer_invoices`

Clients :

- `GET /customers`
- `GET /customers/{id}`

Grand livre et écritures :

- `GET/POST /ledger_entries`
- `GET /ledger_entries/{id}`
- `GET /ledger_entries/{id}/ledger_entry_lines`
- `GET/PUT /ledger_entry_lines/{id}/categories`
- `GET /categories`

Sources :

- `src/lib/integrations/pennylane/client.ts`
- `src/lib/integrations/pennylane/invoice-sync.ts`
- `src/lib/integrations/pennylane/cutoff-ledger.ts`
- `src/lib/integrations/pennylane/cutoff-publishing.ts`

<a id="source-07-api-integrations-6-authentification-des-intégrations"></a>
### 6. Authentification des intégrations

| Intégration | Identifiant | Secret |
| --- | --- | --- |
| Microsoft Entra | `TENANT_ID`, `CLIENT_ID` | `CLIENT_SECRET` |
| Power BI export HTTP | Aucun utilisateur | `POWERBI_EXPORT_TOKEN` |
| Cron Pennylane | Aucun utilisateur | `CRON_SECRET` |
| Pennylane | `PENNYLANE_COMPANY_ID` | `PENNYLANE_API_TOKEN` |
| Worker prédictif | ID privé et périmètre privé | Clés archives privées |

Les noms sont documentés dans `.env.example` sans valeurs.

<a id="source-07-api-integrations-7-reprises-et-reprises-concurrentes"></a>
### 7. Reprises et reprises concurrentes

<a id="source-07-api-integrations-pennylane"></a>
#### Pennylane

- GET retry sur 429/500/502/503/504 ;
- vérification des curseurs vus ;
- sauvegarde du step ;
- reprise incrémentale ;
- erreurs spécifiques à une facture isolées.

<a id="source-07-api-integrations-pca"></a>
#### PCA

- job persistant ;
- navigateur reprend jusqu'à complétion ;
- conflit optimiste en cas d'appel concurrent ;
- résultats lus par pages.

<a id="source-07-api-integrations-retards"></a>
#### Retards

- lot borné ;
- reprise au prochain appel ;
- suppression automatique des factures soldées ;
- conflit détecté sur l'exécution.

<a id="source-07-api-integrations-power-bi"></a>
#### Power BI

- reprise de 429/503 ;
- budget de reprise ;
- découpage DAX ;
- export planifié par partitions.

<a id="source-07-api-integrations-8-erreurs-et-statuts"></a>
### 8. Erreurs et statuts

<a id="source-07-api-integrations-authentification"></a>
#### Authentification

- 401 : session absente ou jeton invalide ;
- 403 : rôle insuffisant ou origine refusée ;
- 503 : intégration désactivée ou secret absent.

<a id="source-07-api-integrations-entrées"></a>
#### Entrées

- 400 : JSON ou UUID invalide ;
- 413 : corps trop volumineux ;
- 415 : type de contenu incorrect ;
- 408 : lecture de corps dépassée.

<a id="source-07-api-integrations-intégrations"></a>
#### Intégrations

- 502 : incapacité à communiquer avec Power BI/Pennylane ;
- erreurs techniques traduites en messages utilisateur ;
- réponse brute limitée pour ne pas exposer un secret ou un document complet.

<a id="source-07-api-integrations-9-limites-non-vérifiées"></a>
### 9. Limites non vérifiées

- aucun token réel n'a été utilisé ;
- aucune API distante n'a été interrogée ;
- aucune écriture Pennylane n'a été effectuée ;
- aucune actualisation Power BI n'a été déclenchée ;
- aucun endpoint Graph actif n'a été identifié ;
- la configuration effective reste inconnue ;
- les permissions Entra/Power BI/Pennylane ne sont pas vérifiables hors environnement.

<a id="source-07-api-integrations-10-contrôles-de-complétude"></a>
### 10. Contrôles de complétude

| Attendu | Résultat |
| --- | --- |
| API internes | Routes Auth, facturation, cut-off, retards, Power BI et prédiction inventoriées |
| Méthodes | GET/POST confirmées depuis les exports `route.ts` |
| Paramètres | Corps Zod, UUID, mois, pagination, offsets et options documentés |
| Formats de réponse | JSON, NDJSON, streams, pages d'export et erreurs décrits |
| Authentification | Entra, CRON_SECRET, POWERBI_EXPORT_TOKEN et Pennylane documentés |
| Reprises | Curseurs, step, jobs, retries, conflits et budgets relevés |
| Erreurs | 400/401/403/408/413/415/503/502 et erreurs métier décrites |
| Services tiers | Microsoft, Power BI et Pennylane confirmés dans le code |
| Secret exposé | Aucun secret ni valeur d'environnement reproduit |
| Appels réels | Aucun appel distant exécuté |

<a id="source-07-api-integrations-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Inventaire des routes et intégrations à partir des implémentations présentes. |


---

<a id="source-08-securite-maintenance-sécurité-et-maintenance"></a>
## Sécurité et maintenance

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 7 du guide d'exécution

<a id="source-08-securite-maintenance-sommaire"></a>
### Sommaire

- [1. Objet](#source-08-securite-maintenance-1-objet)
- [2. Authentification](#source-08-securite-maintenance-2-authentification)
- [3. Autorisations](#source-08-securite-maintenance-3-autorisations)
- [4. Protection des entrées](#source-08-securite-maintenance-4-protection-des-entrées)
- [5. Secrets et variables](#source-08-securite-maintenance-5-secrets-et-variables)
- [6. Protection des données](#source-08-securite-maintenance-6-protection-des-données)
- [7. Journalisation et erreurs](#source-08-securite-maintenance-7-journalisation-et-erreurs)
- [8. Maintenance](#source-08-securite-maintenance-8-maintenance)
- [9. Risques observables](#source-08-securite-maintenance-9-risques-observables)
- [10. Sources principales](#source-08-securite-maintenance-10-sources-principales)
- [Historique](#source-08-securite-maintenance-historique)

<a id="source-08-securite-maintenance-1-objet"></a>
### 1. Objet

Ce document décrit les mécanismes de sécurité effectivement présents dans le dépôt,
les procédures de maintenance observables et les risques ou limites qui nécessitent
une validation technique.

Il ne transforme pas une recommandation en mesure déjà déployée.

<a id="source-08-securite-maintenance-2-authentification"></a>
### 2. Authentification

<a id="source-08-securite-maintenance-21-microsoft-entra"></a>
#### 2.1 Microsoft Entra

Microsoft Entra ID est le fournisseur Auth.js configuré dans `src/auth.config.ts`.

Protections confirmées :

- vérification du tenant du profil ;
- session JWT ;
- durée maximale de 12 heures ;
- page de connexion dédiée ;
- redirection vers `/login` pour les pages sans session ;
- `trustHost: true` pour les hôtes approuvés.

Le `signIn` accepte uniquement un profil dont `profile.tid` correspond au tenant configuré.
Sans tenant, aucune connexion commune n'est acceptée.

Sources :

- `src/auth.config.ts`
- `src/auth.ts`
- `src/proxy.ts`
- `src/app/(auth)/login/page.tsx`

<a id="source-08-securite-maintenance-22-contournement-local"></a>
#### 2.2 Contournement local

`AUTH_DEV_BYPASS=1` crée un utilisateur administrateur local uniquement lorsque :

- `NODE_ENV !== "production"` ;
- `VERCEL` est absent ;
- l'indicateur vaut `1`.

Ce contournement n'est pas actif sur Vercel ni en production.

Source : `src/lib/server/env.ts`.

<a id="source-08-securite-maintenance-3-autorisations"></a>
### 3. Autorisations

<a id="source-08-securite-maintenance-31-rôles"></a>
#### 3.1 Rôles

Hiérarchie :

```text
viewer < editor < admin
```

Garde-fous centraux :

- `requireUser()` : lecteur minimum ;
- `requireEditor()` : éditeur ou administrateur ;
- `requireAdmin()` : administrateur ;
- comptes absents : rôle `null`.

Sources :

- `src/lib/core/roles.ts`
- `src/lib/server/session.ts`
- `src/lib/server/access.ts`

<a id="source-08-securite-maintenance-32-gestion-des-accès"></a>
#### 3.2 Gestion des accès

Le module `/acces` permet à un administrateur :

- d'ajouter un utilisateur ;
- de changer son rôle ;
- de révoquer son accès.

Protections confirmées :

- page réservée aux administrateurs ;
- l'utilisateur ne peut pas modifier ou révoquer son propre accès ;
- les administrateurs présents dans `ADMIN_EMAILS` sont verrouillés ;
- les changements sont écrits dans `audit_log`.

Source : `src/modules/admin/`.

<a id="source-08-securite-maintenance-33-protection-des-routes"></a>
#### 3.3 Protection des routes

Deux couches existent :

1. proxy Next.js pour les pages ;
2. gardes serveur dans les layouts, Server Actions et routes API.

Les routes `/api` ne sont pas interceptées par le proxy Auth.js et doivent appliquer
leur propre protection. Cette règle est visible dans les routes Pennylane, Power BI,
authentification et prédiction.

<a id="source-08-securite-maintenance-4-protection-des-entrées"></a>
### 4. Protection des entrées

Mécanismes confirmés :

- Zod pour les objets, UUID, dates, listes, corps JSON et filtres ;
- corps prédictifs limités à 4096 octets ;
- limite MRR 30 Mo ;
- vérification de l'origine pour les écritures sensibles ;
- validation des contenus Excel ;
- vérification des révisions optimistes ;
- bornes de pagination et limite de lignes ;
- comparaison des filtres Power BI à une liste blanche.

Risques résiduels à valider :

- l'absence d'un garde centralisé pour toutes les futures routes ;
- la qualité des validations métier non codées dans Zod ;
- l'évolution des types d'entrée sans mise à jour des schémas.

<a id="source-08-securite-maintenance-5-secrets-et-variables"></a>
### 5. Secrets et variables

Les secrets restent dans les variables serveur ou dans les fichiers privés locaux.

Variables sensibles présentes :

- `AUTH_SECRET` ;
- `TENANT_ID`, `CLIENT_ID`, `CLIENT_SECRET` ;
- `POWERBI_EXPORT_TOKEN` ;
- `CRON_SECRET` ;
- `PENNYLANE_API_TOKEN` ;
- clés d'archives prédictives ;
- jeton du service prédictif ;
- secrets worker.

Aucune valeur de secret n'est écrite dans les livrables.
Les variables sont inventoriées dans `.env.example` sans valeur personnelle.

Risques :

- exposition accidentelle d'un secret déjà suivi dans Git ;
- absence de rotation documentée ;
- absence de politique de révocation observée ;
- portée effective des secrets non vérifiée sur les tenants réels.

<a id="source-08-securite-maintenance-6-protection-des-données"></a>
### 6. Protection des données

<a id="source-08-securite-maintenance-61-types-de-données"></a>
#### 6.1 Types de données

- montants en `numeric` exact ;
- conversions Decimal dans les calculs ;
- dates ISO sans fuseau pour les données métier ;
- JSON pour les états, snapshots et archives ;
- données chiffrées pour les archives prédictives ;
- journaux avant/après en JSON.

Source : `src/lib/core/money.ts`, `src/lib/core/dates.ts`,
`src/lib/db/schema/`.

<a id="source-08-securite-maintenance-62-export-et-stockage"></a>
#### 6.2 Export et stockage

- les imports MRR sont lus dans le navigateur ;
- les exports sont générés dans le navigateur ;
- les réponses Power BI longues utilisent NDJSON ;
- les données d'intégration sont stockées en base ;
- aucune donnée personnelle n'est copiée dans la documentation.

<a id="source-08-securite-maintenance-63-retention"></a>
#### 6.3 Retention

`predictionRun.retentionMode` est par défaut `MANUAL_HOLD`.
Les publications MRR/facturation conservent les versions précédentes via le statut
`superseded` ou l'archivage.

Une politique globale de rétention, purge ou archivage des logs n'est pas identifiée
dans les sources examinées.

<a id="source-08-securite-maintenance-7-journalisation-et-erreurs"></a>
### 7. Journalisation et erreurs

<a id="source-08-securite-maintenance-71-journal-daudit"></a>
#### 7.1 Journal d'audit

La table `audit_log` contient :

- acteur ;
- module ;
- action ;
- entité ;
- identifiant ;
- valeurs avant/après.

Elle est utilisée par MRR, facturation, cut-off, clients, administration,
Power BI et prédiction.

Source : `src/lib/db/schema/shared.ts`.

<a id="source-08-securite-maintenance-72-erreurs"></a>
#### 7.2 Erreurs

Les erreurs applicatives sont :

- renvoyées sous forme de messages utilisateur ;
- différenciées pour l'authentification ;
- limitées dans les réponses d'intégration ;
- normalisées pour les prédictions ;
- affichées via Sonner côté utilisateur.

Les intégrations Pennylane limitent les détails HTTP ;
Power BI masque les détails sensibles ou tronque les messages trop longs.

<a id="source-08-securite-maintenance-73-absences-observées"></a>
#### 7.3 Absences observées

Aucun outil APM, journal centralisé, alerte ni système de rotation des logs
n'est identifié dans les sources examinées.

Le mécanisme de diagnostic opérationnel en production reste à documenter/valider.

<a id="source-08-securite-maintenance-8-maintenance"></a>
### 8. Maintenance

<a id="source-08-securite-maintenance-81-organisation"></a>
#### 8.1 Organisation

- Next.js dans `src/app/` et `src/modules/` ;
- composants UI sous `src/components/` ;
- services sous `src/lib/` ;
- migrations sous `drizzle/` ;
- scripts d'exploitation sous `scripts/` ;
- documentation existante sous `docs/`.

<a id="source-08-securite-maintenance-82-dépendances"></a>
#### 8.2 Dépendances

Les versions sont déclarées dans `package.json` et verrouillées par `pnpm-lock.yaml`.
Le workflow CI installe avec `--frozen-lockfile`.

Risque :

- aucune procédure de mise à jour automatique des dépendances n'est identifiée ;
- les versions Python de `analyses/` sont séparées des dépendances Next.js.

<a id="source-08-securite-maintenance-83-configuration-par-environnement"></a>
#### 8.3 Configuration par environnement

Le comportement est différent selon :

- `DATABASE_URL` / PGlite ;
- `VERCEL` / `VERCEL_ENV` ;
- `NODE_ENV` ;
- `AUTH_DEV_BYPASS` ;
- gardes Pennylane ;
- gardes prédictives ;
- environnement Power BI.

Les prévisualisations ignorent les migrations pour protéger la base de production.

<a id="source-08-securite-maintenance-84-migrations"></a>
#### 8.4 Migrations

`scripts/migrate.mjs` :

- utilise `DATABASE_URL_UNPOOLED` ou `DATABASE_URL` ;
- ignore les migrations en prévisualisation ;
- lance `drizzle-kit migrate` ;
- nécessite Neon sur Vercel.

Les migrations sont générées par Drizzle dans `drizzle/`.
La procédure destructive ou rollback n'est pas complètement documentée dans le dépôt.

<a id="source-08-securite-maintenance-85-sauvegarde-et-restauration"></a>
#### 8.5 Sauvegarde et restauration

Aucune procédure automatisée de sauvegarde/restauration n'est identifiable dans
les scripts ou workflows examinés.

La sauvegarde Neon, les snapshots, la restauration et les tests de restauration
doivent être définis par l'équipe technique.

<a id="source-08-securite-maintenance-86-tâches-dexploitation"></a>
#### 8.6 Tâches d'exploitation

Tâches confirmées :

- cron Pennylane toutes les 15 minutes ;
- synchronisation Pennylane par lots ;
- synchronisation des retards ;
- actualisation Fact_Revenue à la demande ;
- worker prédictif séparé ;
- export Power BI.

Aucune planification d'autres sauvegardes ou purges n'est identifiée.

<a id="source-08-securite-maintenance-87-déploiement"></a>
#### 8.7 Déploiement

- validation GitHub sur PR/push ;
- build Vercel ;
- déploiement production manuel préconstruit ;
- confirmation humaine requise ;
- migration Neon pendant le build.

Risques :

- `deploy-prod.yml` supprime `.git` avant le build Vercel ;
- les migrations sont appliquées au déploiement production ;
- aucun rollback applicatif automatique n'est décrit.

<a id="source-08-securite-maintenance-9-risques-observables"></a>
### 9. Risques observables

| Risque | Preuve | Gravité probable |
| --- | --- | --- |
| Secrets réels absents du dépôt non vérifiable | Aucun `.env.local` ni valeur consulté | À confirmer |
| Procédure de sauvegarde/restauration absente | Aucun script identifié | Élevée |
| Rotation des secrets non documentée | `.env.example` seulement | Moyenne |
| Observabilité externe absente | Aucun APM/log central identifié | Moyenne |
| Migrations production sans rollback automatisé | `migrate.mjs` et workflow | Élevée |
| Écritures Pennylane potentiellement bloquées | Garde-fous présents | Faible tant que configuré |
| Worker prédictif hors Vercel | Intégration séparée non déployée | Moyenne |
| Captures et interface non exécutées | Aucun lancement | Moyenne |

<a id="source-08-securite-maintenance-10-sources-principales"></a>
### 10. Sources principales

- `src/auth.config.ts`
- `src/proxy.ts`
- `src/lib/server/session.ts`
- `src/lib/server/access.ts`
- `src/lib/server/env.ts`
- `src/lib/db/schema/shared.ts`
- `src/app/api/pennylane/invoices/sync/route.ts`
- `src/lib/integrations/pennylane/client.ts`
- `src/lib/integrations/powerbi/export.ts`
- `scripts/migrate.mjs`
- `vercel.json`
- `.github/workflows/`
- `.env.example`

<a id="source-08-securite-maintenance-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Sécurité, maintenance et risques décrits à partir des sources disponibles. |


---

<a id="source-09-tests-validation-tests-et-validation"></a>
## Tests et validation

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 7 du guide d'exécution

<a id="source-09-tests-validation-sommaire"></a>
### Sommaire

- [1. Objet](#source-09-tests-validation-1-objet)
- [2. Cadre de test](#source-09-tests-validation-2-cadre-de-test)
- [3. Configuration Vitest](#source-09-tests-validation-3-configuration-vitest)
- [4. Commande exacte](#source-09-tests-validation-4-commande-exacte)
- [5. Inventaire des tests](#source-09-tests-validation-5-inventaire-des-tests)
- [6. Tests unitaires et logiques](#source-09-tests-validation-6-tests-unitaires-et-logiques)
- [7. Tests d'intégration](#source-09-tests-validation-7-tests-dintégration)
- [8. Tests fonctionnels/UI](#source-09-tests-validation-8-tests-fonctionnelsui)
- [9. Résultats réellement exécutés](#source-09-tests-validation-9-résultats-réellement-exécutés)
- [10. CI](#source-09-tests-validation-10-ci)
- [11. Migration](#source-09-tests-validation-11-migration)
- [12. Tests absents ou incomplets](#source-09-tests-validation-12-tests-absents-ou-incomplets)
- [13. Anomalies observables](#source-09-tests-validation-13-anomalies-observables)
- [14. Procédure de validation recommandée](#source-09-tests-validation-14-procédure-de-validation-recommandée)
- [15. Contrôles de complétude](#source-09-tests-validation-15-contrôles-de-complétude)
- [Historique](#source-09-tests-validation-historique)

<a id="source-09-tests-validation-1-objet"></a>
### 1. Objet

Ce document inventorie les outils de test présents, les commandes exactes,
les types de tests identifiés et les résultats réellement observés.

Aucun résultat n'est déclaré réussi sans exécution locale observée.

<a id="source-09-tests-validation-2-cadre-de-test"></a>
### 2. Cadre de test

Outils principaux :

- Vitest 5.0.4 ;
- plugin React Vite 6.1.2 ;
- vite-tsconfig-paths ;
- PGlite 0.5.9 ;
- Biome 2.4.2 ;
- Next.js typegen et TypeScript ;
- GitHub Actions sur Node.js 22.

Source : `package.json`, `vitest.config.mts`.

<a id="source-09-tests-validation-3-configuration-vitest"></a>
### 3. Configuration Vitest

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

<a id="source-09-tests-validation-4-commande-exacte"></a>
### 4. Commande exacte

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

<a id="source-09-tests-validation-5-inventaire-des-tests"></a>
### 5. Inventaire des tests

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

<a id="source-09-tests-validation-6-tests-unitaires-et-logiques"></a>
### 6. Tests unitaires et logiques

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

<a id="source-09-tests-validation-7-tests-dintégration"></a>
### 7. Tests d'intégration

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

<a id="source-09-tests-validation-8-tests-fonctionnelsui"></a>
### 8. Tests fonctionnels/UI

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

<a id="source-09-tests-validation-9-résultats-réellement-exécutés"></a>
### 9. Résultats réellement exécutés

Aucune commande de test n'a été exécutée dans le worktree d'audit.

Par conséquent :

- aucun nombre de tests réussis ;
- aucun nombre d'échecs ;
- aucune couverture ;
- aucune durée ;
- aucune commande build réussie ;
- aucune validation de migration exécutée.

Ne pas interpréter la présence de tests comme une preuve d'exécution passée.

<a id="source-09-tests-validation-10-ci"></a>
### 10. CI

Le workflow `.github/workflows/validate.yml` exécute :

1. `pnpm install --frozen-lockfile` ;
2. `pnpm lint` ;
3. `pnpm typecheck` ;
4. `pnpm test` ;
5. `pnpm build`.

Le workflow est déclenché sur PR et sur certaines branches.

Cela confirme la présence d'un pipeline, pas son dernier résultat dans le dépôt.

<a id="source-09-tests-validation-11-migration"></a>
### 11. Migration

Il existe 24 migrations SQL sous `drizzle/`.

Une migration locale PGlite est testée par `src/lib/db/migration.test.ts`.

Aucune migration n'a été appliquée dans la base du worktree.

<a id="source-09-tests-validation-12-tests-absents-ou-incomplets"></a>
### 12. Tests absents ou incomplets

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

<a id="source-09-tests-validation-13-anomalies-observables"></a>
### 13. Anomalies observables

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

<a id="source-09-tests-validation-14-procédure-de-validation-recommandée"></a>
### 14. Procédure de validation recommandée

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

<a id="source-09-tests-validation-15-contrôles-de-complétude"></a>
### 15. Contrôles de complétude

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

<a id="source-09-tests-validation-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Inventaire des tests et résultats vérifiables de la sous-tâche 7. |


---

<a id="source-10-rapport-audit-documentation-audit-qualité-final-et-validation-documentaire"></a>
## Audit qualité final et validation documentaire

**Projet :** Opencell Finance  
**Version documentaire :** 1.1  
**Date de vérification :** 7 décembre 2026  
**Périmètre :** documentation du worktree isolé et rapprochement ciblé avec le code source  
**Statut final :** **validé avec réserves**

<a id="source-10-rapport-audit-documentation-sommaire"></a>
### Sommaire

- [1. Objet et méthode](#source-10-rapport-audit-documentation-1-objet-et-méthode)
- [2. Inventaire des livrables](#source-10-rapport-audit-documentation-2-inventaire-des-livrables)
- [3. Résultats des contrôles](#source-10-rapport-audit-documentation-3-résultats-des-contrôles)
- [4. Anomalies et état de résolution](#source-10-rapport-audit-documentation-4-anomalies-et-état-de-résolution)
- [5. Éléments non vérifiables et limites](#source-10-rapport-audit-documentation-5-éléments-non-vérifiables-et-limites)
- [6. Recommandations](#source-10-rapport-audit-documentation-6-recommandations)
- [7. Vérification finale et statut](#source-10-rapport-audit-documentation-7-vérification-finale-et-statut)
- [Historique](#source-10-rapport-audit-documentation-historique)

<a id="source-10-rapport-audit-documentation-1-objet-et-méthode"></a>
### 1. Objet et méthode

Cet audit termine la série documentaire sans modifier l’application. Il vérifie l’existence et la
cohérence des livrables, confronte les affirmations importantes aux sources disponibles, contrôle les
références, les commandes, les diagrammes et les informations sensibles, puis relève les validations
qui nécessitent un environnement ou une décision métier.

Méthode :

- lecture de l’ensemble des documents techniques, du guide utilisateur et du rapport de cohérence ;
- revue des treize sources Mermaid et rapprochement des flux avec les routes, les schémas et les
  configurations indiqués dans la documentation ;
- vérification ciblée de `package.json`, de la configuration Vitest, des workflows GitHub Actions,
  de `vercel.json`, des gardes d’accès, de la configuration Auth.js, de l’accès à la base et de la
  liste blanche d’export Power BI ;
- contrôle automatisé des liens Markdown et des références à des fichiers source ;
- recherche de motifs de secrets et d’adresses e-mail dans les documents, sans reproduire de valeur ;
- comparaison des parcours documentés avec les libellés et composants du guide utilisateur.

Les vérifications de texte ne sont pas une preuve d’absence absolue de données confidentielles.
Aucun test applicatif, build, appel externe, accès à une base de production ou parcours navigateur
n’a été exécuté dans le cadre de cet audit.

<a id="source-10-rapport-audit-documentation-2-inventaire-des-livrables"></a>
### 2. Inventaire des livrables

| Livrable | Contrôle |
| --- | --- |
| [01 — Audit général](./documentation_technique/01_Audit_General_Projet.md) | Présent ; cartographie et limites documentées. |
| [01 — Présentation générale](./documentation_technique/01_Presentation_Generale.md) | Présent ; synthèse des modules et technologies. |
| [02 — Architecture logicielle](./documentation_technique/02_Architecture_Software.md) | Présent ; couches, sécurité, API et déploiement décrits. |
| [03 — Analyse fonctionnelle et métier](./documentation_technique/03_Analyse_Fonctionnelle_Metier.md) | Présent ; acteurs, parcours et limites documentés. |
| [03 — Spécifications fonctionnelles et techniques](./documentation_technique/03_Specifications_Fonctionnelles_Techniques.md) | Présent ; exigences tracées au code. |
| [04 — Algorithmes et traitements](./documentation_technique/04_Algorithmes_Traitements.md) | Présent ; formules, seuils et limites recensés. |
| [05 — Modèle de données](./documentation_technique/05_Modele_Donnees.md) | Présent ; tables, clés, vues et relations distinguées. |
| [06 — Installation et configuration](./documentation_technique/06_Installation_Configuration.md) | Présent ; commandes et variables principales documentées. |
| [07 — API et intégrations](./documentation_technique/07_API_Integrations.md) | Présent ; routes et intégrations inventoriées. |
| [08 — Sécurité et maintenance](./documentation_technique/08_Securite_Maintenance.md) | Présent ; contrôles et limites observables décrits. |
| [09 — Tests et validation](./documentation_technique/09_Tests_Validation.md) | Présent ; résultats historiques distingués des tests non exécutés. |
| [Guide utilisateur](./guide_utilisateur/Guide_Utilisateur_Complet.md) | Présent ; limite d’observation et absence de captures signalées. |
| [Rapport de cohérence](./rapport_coherence/09_Rapport_Coherence.md) | Présent ; treize diagrammes rapprochés des sources. |
| [Sources Mermaid d’architecture](./diagrammes/architecture) | Cinq fichiers présents. |
| [Sources Mermaid de données](./diagrammes/donnees) | Huit fichiers présents. |
| `documentation/README.md` | Créé dans cette sous-tâche comme point d’entrée, conformément au guide. |
| `10_Rapport_Audit_Documentation.md` | Créé dans cette sous-tâche ; présent rapport. |

Les dossiers `diagrammes/uml/`, `diagrammes/processus/` et `guide_utilisateur/images/` ne sont pas
créés. Les diagrammes UML et les captures d’écran ne sont pas nécessaires pour affirmer un
comportement non observé ; le rapport de cohérence justifie les types de diagrammes retenus. Le guide
utilisateur explique que l’interface n’a pas pu être observée et n’utilise donc pas d’images fictives.

<a id="source-10-rapport-audit-documentation-3-résultats-des-contrôles"></a>
### 3. Résultats des contrôles

<a id="source-10-rapport-audit-documentation-matrice-de-conformité-des-dix-sous-tâches"></a>
#### Matrice de conformité des dix sous-tâches

| Sous-tâche | Livrable(s) de référence | Résultat de la vérification |
| --- | --- | --- |
| 1 — Cartographie | `01_Audit_General_Projet.md` | Conforme : périmètre, méthode, technologies, arborescence, commandes, modules, tests et limites sont décrits. L’état des dossiers générés est maintenant daté. |
| 2 — Architecture | `02_Architecture_Software.md` et cinq diagrammes d’architecture | Conforme avec réserve d’environnement : couches, appels, rôles, API, erreurs et déploiement sont documentés. Les cinq diagrammes ont été rendus lors de la sous-tâche 9. |
| 3 — Fonctionnel et métier | `03_Analyse_Fonctionnelle_Metier.md` | Conforme au code : les modules, acteurs, parcours, entrées/sorties, règles et limites sont décrits. L’observation interactive reste non vérifiée. |
| 4 — Algorithmes | `04_Algorithmes_Traitements.md` | Conforme à la documentation du code : traitements, formules, seuils, exemples et tests associés sont recensés. Les tests ne sont pas déclarés exécutés. |
| 5 — Données et intégrations | `05_Modele_Donnees.md`, `07_API_Integrations.md` et huit diagrammes de données | Conforme aux schémas/routes contrôlés ; les données réelles, droits externes et synchronisations de production ne sont pas vérifiés. |
| 6 — Consolidation technique | Documents 01 Présentation, 02 Architecture, 03 Spécifications, 04 Algorithmes, 05 Données, 06 Installation et 07 API | Conforme après ajout des sommaires navigables et harmonisation des versions/historiques manquants. Les commandes restent vérifiées statiquement, sans exécution dans cet audit. |
| 7 — Sécurité, maintenance et tests | `08_Securite_Maintenance.md` et `09_Tests_Validation.md` | Conforme avec réserves : mesures présentes, risques, lacunes et absence de résultats d’exécution sont distingués. |
| 8 — Guide utilisateur | `Guide_Utilisateur_Complet.md` | Conforme selon la solution de repli explicitement autorisée par le guide : parcours décrits à partir du code ; aucune capture ni recette navigateur n’est inventée. |
| 9 — Diagrammes et cohérence | 13 fichiers `.mmd` et `09_Rapport_Coherence.md` | Conforme : diagrammes rapprochés des sources, distinction entre calcul rapide et durable, et relations logiques clarifiées. Le rendu des treize fichiers est consigné dans le rapport de cohérence. |
| 10 — Audit final | `10_Rapport_Audit_Documentation.md` et `documentation/README.md` | Conforme avec réserves : contrôles consolidés, anomalies classées, README ajouté, limites et statut final explicités. |

| Contrôle requis | Résultat |
| --- | --- |
| Existence des livrables | Les documents attendus sont présents après création du README et du présent rapport. |
| Contenu et cohérence | Les documents distinguent implémentation, garde de configuration et éléments non vérifiés ; les parcours rapide et durable de prédiction restent séparés. |
| Affirmations techniques | Les technologies, rôles, routes, stockage, commandes et intégrations ont été confrontés aux fichiers de configuration et aux sources citées. |
| Références source | 338 références textuelles de chemins/fichiers contrôlées : 336 résolues dans le worktree et 2 vers le guide d’exécution, lisible dans le dépôt d’origine mais absent du worktree. |
| Règles, formules et données | Les documents donnent les sources de calcul et les schémas concernés ; les rapprochements logiques des retards ne sont pas présentés comme des clés étrangères. |
| Permissions et API | Les gardes `viewer`/`editor`/`admin`, les exceptions CRON et Power BI et les méthodes HTTP répertoriées concordent avec les routes contrôlées. |
| Installation et tests | Les commandes présentées correspondent aux scripts du `package.json`, à `vitest.config.mts` et au workflow `validate.yml`. Aucune commande de test ou de build n’a été exécutée dans cet audit. |
| Diagrammes et liens | Treize fichiers Mermaid sont présents et cités. Le rapport de cohérence antérieur consigne leur rendu sans erreur ; le rendu n’a pas été relancé ici. |
| Captures et légendes | Aucune capture réelle ni légende d’image n’est livrée ; l’absence et le motif sont explicitement signalés dans le guide utilisateur. |
| Liens et ancres | Contrôle automatisé final : 318 références Markdown vérifiées, dont 139 liens vers des fichiers et 179 ancres internes ; 0 cible ou ancre manquante. |
| Secrets et données personnelles | Aucun motif de secret ou d’adresse e-mail n’a été trouvé par le contrôle automatisé. Cela ne remplace pas une revue exhaustive de confidentialité. |
| Guide utilisateur et technique | Les rôles, routes, exports, modules et distinction entre estimation rapide et traitement durable sont cohérents aux points contrôlés. |

Comptages recoupés dans le worktree : 20 fichiers de routes API, 109 fichiers de test sous `src/`
et 13 sources Mermaid. Ces nombres décrivent un inventaire de fichiers, pas la couverture ni la
réussite des tests.

<a id="source-10-rapport-audit-documentation-précisions-sur-les-rapprochements-au-code"></a>
#### Précisions sur les rapprochements au code

- `package.json` confirme les scripts `dev`, `build`, `start`, `lint`, `format`, `typecheck`, `test`,
  les commandes de base et le worker prédictif ; le workflow de validation lance lint, typecheck,
  tests et build avec Node.js 22.
- `src/auth.config.ts`, `src/proxy.ts` et `src/lib/server/session.ts` confirment l’authentification
  Microsoft, la session JWT de 12 heures, le bypass local restreint, la protection des pages et les
  rôles applicatifs. Les routes `/api` sortent du proxy et appliquent leur propre garde ; les
  exceptions cron et export Power BI utilisent un jeton dédié.
- `src/lib/db/index.ts` confirme Neon lorsque `DATABASE_URL` est défini et PGlite local sinon,
  avec synchronisation locale du schéma. `scripts/migrate.mjs` et `vercel.json` confirment les
  migrations en build de production et le cron Pennylane.
- `src/lib/core/money.ts` confirme `Decimal`, la précision 40 et l’arrondi `ROUND_HALF_UP`.
- `src/lib/integrations/powerbi/export.ts` confirme les identifiants de datasets exposés et les
  vues sous-jacentes, notamment `fae_accrual` vers `fae_accrual_active`.
- Les séquences d’architecture séparent bien `/api/prediction/calculate` du parcours de jobs
  durables utilisant un worker optionnel.

<a id="source-10-rapport-audit-documentation-4-anomalies-et-état-de-résolution"></a>
### 4. Anomalies et état de résolution

| Gravité | Constat | État / effet |
| --- | --- | --- |
| Bloquante à la livraison documentaire | Le point d’entrée `documentation/README.md` et le rapport final manquaient avant cette sous-tâche. | **Résolu** : les deux fichiers sont créés et répertorient les livrables. |
| Modérée — réserve | L’interface n’a pas été observée dans un navigateur ; aucune capture réelle ne peut être vérifiée. | Non résolu dans cet environnement ; le repli prévu par le guide est appliqué et explicitement documenté. |
| Modérée — réserve | Tests, build, migrations et appels aux intégrations n’ont pas été exécutés pour cet audit. | Les commandes et configurations sont vérifiées statiquement ; aucun succès d’exécution n’est revendiqué. |
| Modérée — réserve | Configuration, données et permissions des environnements de production, ainsi que la disponibilité du worker, ne sont pas accessibles. | À confirmer par l’équipe d’exploitation dans un environnement autorisé. |
| Mineure | Le guide d’exécution est présent dans le dépôt d’origine `C:\Projet_Analyse_Survie\Opencell_Finance`, mais n’est pas inclus dans le worktree isolé. | Il a servi de référentiel à cette sous-tâche ; aucun lien local cassé vers lui n’est ajouté aux nouveaux livrables. |
| Mineure | Le README à la racine du dépôt contient uniquement « read me ». | Hors périmètre de correction : le présent `documentation/README.md` fournit le point d’entrée documentaire demandé. |

L'audit initial a relevé l'absence de sommaires navigables dans plusieurs documents longs. Le
contrôle de complétude inter-tâches a conduit à ajouter des sommaires aux documents longs et à
uniformiser leurs versions et historiques. Le README reste la navigation générale du corpus.

<a id="source-10-rapport-audit-documentation-5-éléments-non-vérifiables-et-limites"></a>
### 5. Éléments non vérifiables et limites

- Connexion réelle Microsoft Entra, autorisations effectives, données de Neon et paramètres Vercel.
- Lectures/écritures réelles dans Pennylane, exécution de requêtes Power BI et accès Microsoft Graph.
- Interface utilisateur, libellés rendus et parcours complets avec des comptes réels.
- Présence d’un worker de prédiction réellement déployé, moteur Python approuvé et exécution durable.
- Conformité comptable des règles, seuils et sorties ; ces éléments demandent une validation métier.
- Résultats récents de CI et couverture des tests ; le dépôt seul ne permet pas de confirmer leur état.
- Politique opérationnelle de sauvegarde/restauration, rétention globale, rotation des secrets et
  procédures d’incident au-delà de ce qui est décrit dans les sources.

Les répertoires `node_modules/` et `.next/` sont présents au moment de ce contrôle, contrairement à
l’état consigné dans les rapports des sous-tâches précédentes ; `.pglite/` est absent. Leur présence
ne prouve pas qu’un test, un build ou un lancement applicatif a réussi. Le code applicatif, les tests,
les manifestes, les migrations et les configurations de déploiement n’ont pas été modifiés.

<a id="source-10-rapport-audit-documentation-6-recommandations"></a>
### 6. Recommandations

1. Réaliser une recette navigateur authentifiée et ajouter des captures réelles anonymisées si elles
   sont autorisées.
2. Exécuter lint, typecheck, tests et build dans un environnement maîtrisé ; enregistrer les résultats
   avec leur date et leur commit.
3. Faire confirmer par les équipes métier les règles de facturation, de clôture et de prédiction.
4. Faire valider les procédures d’exploitation absentes des sources : sauvegarde/restauration,
   rotation des secrets, observabilité et reprise de déploiement.
5. Conserver les protections Pennylane et de prédiction jusqu’à validation explicite des
   responsables concernés.

<a id="source-10-rapport-audit-documentation-7-vérification-finale-et-statut"></a>
### 7. Vérification finale et statut

Après création des livrables de cette sous-tâche, les contrôles suivants ont été exécutés :

- `documentation/README.md` et le présent rapport ont été relus ;
- 318 références Markdown dans les 15 fichiers Markdown ont été vérifiées (139 liens vers des fichiers
  et 179 ancres internes) : 0 cible ou ancre manquante ;
- les références aux fichiers source ont été contrôlées ; les seules cibles absentes du worktree
  correspondent au guide d’exécution fourni dans le dépôt d’origine ;
- aucun changement n’apparaît hors de `documentation/` ;
- les 12 documents techniques, le guide utilisateur, le rapport de cohérence et les 13 diagrammes
  Mermaid sont présents.

<a id="source-10-rapport-audit-documentation-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Première rédaction de l’audit qualité final. |
| 2026-12-07 | 1.1 | Revue inter-tâches ; ajout de sommaires et harmonisation des métadonnées documentaires. |

**Statut : validé avec réserves.** Le corpus est structuré et cohérent au regard des contrôles
documentaires et des sources consultables. Il ne peut pas être déclaré entièrement validé en
production tant que l’interface, les tests/build, les services externes et les règles métier n’ont
pas été vérifiés dans leurs environnements respectifs.


---

<a id="source-guide-utilisateur-complet-guide-utilisateur-complet-opencell-finance"></a>
## Guide utilisateur complet — Opencell Finance

**Version documentaire :** 1.0  
**Date :** 7 décembre 2026  
**Public :** utilisateurs métier, éditeurs et administrateurs de l’application

<a id="source-guide-utilisateur-complet-sommaire"></a>
### Sommaire

- [1. Objet et statut de ce guide](#source-guide-utilisateur-complet-1-objet-et-statut-de-ce-guide)
- [2. Accès à l’application](#source-guide-utilisateur-complet-2-accès-à-lapplication)
- [3. Comprendre les rôles](#source-guide-utilisateur-complet-3-comprendre-les-rôles)
- [4. Navigation générale](#source-guide-utilisateur-complet-4-navigation-générale)
- [5. Prévision de revenus (MRR)](#source-guide-utilisateur-complet-5-prévision-de-revenus-mrr)
- [6. Base de facturation](#source-guide-utilisateur-complet-6-base-de-facturation)
- [7. Écritures de cut-off](#source-guide-utilisateur-complet-7-écritures-de-cut-off)
- [8. Factures en retard](#source-guide-utilisateur-complet-8-factures-en-retard)
- [9. Base clients](#source-guide-utilisateur-complet-9-base-clients)
- [10. Sources de données](#source-guide-utilisateur-complet-10-sources-de-données)
- [11. Gestion des accès](#source-guide-utilisateur-complet-11-gestion-des-accès)
- [12. Prédiction du délai de règlement](#source-guide-utilisateur-complet-12-prédiction-du-délai-de-règlement)
- [13. Erreurs fréquentes et solutions vérifiées](#source-guide-utilisateur-complet-13-erreurs-fréquentes-et-solutions-vérifiées)
- [14. Bonnes pratiques](#source-guide-utilisateur-complet-14-bonnes-pratiques)
- [15. Éléments à confirmer et captures](#source-guide-utilisateur-complet-15-éléments-à-confirmer-et-captures)
- [16. Sources examinées](#source-guide-utilisateur-complet-16-sources-examinées)
- [Historique du document](#source-guide-utilisateur-complet-historique-du-document)

<a id="source-guide-utilisateur-complet-1-objet-et-statut-de-ce-guide"></a>
### 1. Objet et statut de ce guide

Ce guide décrit les parcours utilisateur identifiés dans les pages, composants et libellés français du
code d’Opencell Finance. Il vise à expliquer les actions disponibles sans demander au lecteur de
connaissances en programmation.

<a id="source-guide-utilisateur-complet-statut-des-informations"></a>
#### Statut des informations

| Mention | Signification |
|---|---|
| **Confirmé dans le code** | Le parcours, le contrôle ou le libellé existe dans les sources examinées. |
| **À vérifier dans l’interface** | Le parcours est documenté à partir du code, mais n’a pas été exécuté dans un navigateur. |
| **Dépend de la configuration** | La disponibilité dépend des droits, des connexions ou des paramètres de l’environnement. |

**Limite importante :** l’interface n’a pas pu être ouverte dans cet environnement. Le lancement
local a été interrompu par Next.js avant qu’une page soit accessible. Aucune capture d’écran réelle
n’a donc été produite et aucun parcours utilisateur n’est présenté comme testé de bout en bout.
Les libellés ci-dessous proviennent des traductions françaises du dépôt. L’adresse de production,
les données affichées et la configuration active doivent être confirmées par l’équipe Opencell.

<a id="source-guide-utilisateur-complet-2-accès-à-lapplication"></a>
### 2. Accès à l’application

<a id="source-guide-utilisateur-complet-21-prérequis"></a>
#### 2.1 Prérequis

- Un compte Microsoft professionnel est nécessaire pour se connecter.
- Un accès applicatif doit avoir été accordé par un administrateur Opencell.
- Certaines actions nécessitent le rôle **Éditeur** ou **Administrateur**.
- Les modules qui interrogent Pennylane ou Power BI nécessitent une configuration active de ces
  connexions. Leur disponibilité ne peut pas être déduite du seul accès à l’application.

L’adresse Web de l’environnement de production n’est pas définie dans le code analysé : demandez-la
à votre administrateur.

<a id="source-guide-utilisateur-complet-22-connexion"></a>
#### 2.2 Connexion

1. Ouvrez l’adresse de l’application fournie par votre équipe.
2. Sur l’écran **Connexion**, choisissez **Se connecter avec Microsoft**.
3. Authentifiez-vous avec votre compte Microsoft professionnel.
4. Après connexion, l’application ouvre le module **Base de facturation** par défaut.

Si l’authentification est refusée ou interrompue, réessayez. Si l’écran indique que votre compte
n’a pas accès à Opencell Finance, demandez à un administrateur de vous accorder un rôle.

<a id="source-guide-utilisateur-complet-23-déconnexion-langue-et-thème"></a>
#### 2.3 Déconnexion, langue et thème

Le menu du compte se trouve en haut à droite. Ouvrez-le pour :

- choisir le thème **Auto**, **Clair** ou **Sombre** ;
- choisir la langue **Français** ou **English** ;
- sélectionner **Se déconnecter** pour terminer la session.

Le menu et ces choix sont confirmés dans le composant de navigation. Leur rendu visuel n’a pas été
observé en direct.

<a id="source-guide-utilisateur-complet-3-comprendre-les-rôles"></a>
### 3. Comprendre les rôles

| Rôle affiché | Capacités décrites dans l’application |
|---|---|
| **Lecteur** (`viewer`) | Consulte les modules et leurs données. Une bannière rappelle le mode lecture seule. Des exports locaux restent disponibles lorsque le module les propose. |
| **Éditeur** (`editor`) | Dispose des droits de consultation et peut effectuer les saisies ou opérations métier autorisées. Peut notamment lancer le calcul rapide des délais de règlement. |
| **Administrateur** (`admin`) | Dispose des droits éditeur et peut gérer les accès. Certaines opérations Pennylane restent soumises à la configuration de l’intégration. |

Les contrôles de droits sont appliqués par l’application, pas seulement par l’affichage des boutons.
Un utilisateur sans rôle applicatif voit un message **Accès non autorisé** et peut se déconnecter.
La page **Gestion des accès** est réservée aux administrateurs.

<a id="source-guide-utilisateur-complet-4-navigation-générale"></a>
### 4. Navigation générale

Sur ordinateur, la navigation se trouve dans la barre latérale. Elle est organisée en sections :

| Section | Modules |
|---|---|
| **Facturation** | Prévision de revenus ; Base de facturation |
| **Clôture** | Écritures de cut-off |
| **Recouvrement** | Factures en retard ; Prédiction du délai de règlement |
| **Données** | Base clients ; Sources de données |
| **Administration** | Gestion des accès (administrateurs uniquement) |

Sur un écran étroit, ouvrez la navigation avec le bouton de menu en haut à gauche. Sur ordinateur,
la barre latérale peut être repliée ou dépliée par son bord droit. Le fil d’Ariane de la barre
supérieure indique le module courant.

Le chemin d’accueil `/` redirige vers **Base de facturation**. Les adresses de routes suivantes
sont celles définies dans l’application :

| Module | Chemin |
|---|---|
| Prévision de revenus | `/mrr` |
| Base de facturation | `/facturation` |
| Écritures de cut-off | `/cut-off` |
| Factures en retard | `/retards` |
| Prédiction du délai de règlement | `/prediction` |
| Base clients | `/clients` |
| Sources de données | `/donnees` |
| Gestion des accès | `/acces` |

<a id="source-guide-utilisateur-complet-5-prévision-de-revenus-mrr"></a>
### 5. Prévision de revenus (MRR)

Ce module gère les versions de prévision, les scénarios, les lignes MRR, les prestations
Professional Services et les contrôles associés.

<a id="source-guide-utilisateur-complet-51-créer-ou-ouvrir-une-version"></a>
#### 5.1 Créer ou ouvrir une version

1. Ouvrez **Prévision de revenus**.
2. Dans la liste des versions, sélectionnez une version existante pour la consulter ou la reprendre.
3. Pour créer une version, choisissez **Nouveau MRR**, puis le point de départ proposé :
   - **MRR vide** pour saisir les lignes ;
   - **À partir de Power BI** pour charger les données disponibles ; cette option nécessite un
     instantané Fact_Revenue actualisé ;
   - **Importer un classeur Excel** pour charger un classeur reconnu ;
   - **Dupliquer une version** pour démarrer à partir d’une version existante.
4. Vérifiez le mois de clôture et le contenu du brouillon avant de le modifier.

Le code reconnaît notamment les formats « MRR final », v6 à trois scénarios et v2 historique pour
l’import MRR. Le fichier est lu dans le navigateur.

<a id="source-guide-utilisateur-complet-52-travailler-dans-une-version"></a>
#### 5.2 Travailler dans une version

Choisissez le **Scénario** et l’**Exercice** dans les sélecteurs de la version. Les onglets sont :

- **Tableau de bord** : indicateurs, évolution et pont du MRR ;
- **Lignes MRR** : lignes d’abonnement et montants mensuels ;
- **Clients** : lecture des données par client ;
- **Professional Services** : lignes de prestations ;
- **Historique et contrôles** : journal, anomalies et vérifications.

Dans un brouillon, un éditeur peut ajouter ou modifier des lignes et des mouvements, modifier les
scénarios, gérer l’horizon, saisir les prestations et changer le mois de clôture. Les changements
du mois de clôture peuvent remplacer les prévisions qui deviennent des mois réels : l’écran demande
confirmation avant cette opération.

Le bouton **Exporter** produit un classeur. Il ne valide pas la version.

<a id="source-guide-utilisateur-complet-53-valider-une-version"></a>
#### 5.3 Valider une version

1. Ouvrez **Historique et contrôles** et examinez les éléments signalés.
2. Corrigez les contrôles bloquants du brouillon.
3. Choisissez **Valider la version**, puis confirmez.

Une version validée est figée. Pour la faire évoluer, créez la version suivante à partir de celle-ci.
Les brouillons peuvent être renommés, archivés lorsque leur état le permet, ou supprimés par un
éditeur. L’archivage conserve la version ; la suppression d’un brouillon est définitive.

**Sources de référence :** [page MRR](<../src/app/(app)/mrr/page.tsx>),
[workspace MRR](../src/modules/mrr/workspace.tsx),
[libellés français MRR](../src/i18n/messages/fr/mrr.json).

<a id="source-guide-utilisateur-complet-6-base-de-facturation"></a>
### 6. Base de facturation

La Base de facturation est un assistant en quatre étapes. Elle utilise une version MRR validée ou
un classeur importé pour préparer les lignes de revenus prévisionnels.

<a id="source-guide-utilisateur-complet-étape-1-source"></a>
#### Étape 1 — Source

1. Choisissez **Depuis un MRR validé** et sélectionnez une version, ou choisissez **Depuis un import**.
2. Pour l’import, déposez un fichier ou choisissez **Choisir un fichier**. Les formats acceptés par
   l’interface sont `.xlsx` et `.xlsm`, jusqu’à 30 Mo.
3. Vérifiez le **Mois de clôture**. Il est prérempli lorsque la source le contient ; sinon, saisissez-le.

Le classeur est lu dans le navigateur. La source n’est pas envoyée avant la génération.

<a id="source-guide-utilisateur-complet-étape-2-vérification"></a>
#### Étape 2 — Vérification

Passez en revue les chiffres, les anomalies et les points à compléter. Les anomalies bloquantes
empêchent de poursuivre vers la génération. Si un complément est proposé, renseignez les
informations applicables, par exemple le client facturé, le taux de TVA, le délai de paiement, la
périodicité ou la date d’ancrage, puis enregistrez-le.

<a id="source-guide-utilisateur-complet-étape-3-paramètres"></a>
#### Étape 3 — Paramètres

- Choisissez **Tous les scénarios** ou sélectionnez ceux à générer.
- Choisissez le mode de délai de paiement présenté : **Par client**, **Global** ou **Modèle**.
- Activez ou désactivez **Exiger des lignes complètes avant export** selon la procédure métier.
- Vérifiez le résumé affiché : scénarios, nombre de lignes, total HT et mode de délai.

Le mode strict bloque la génération lorsque les lignes sont incomplètes. Les réglages sont conservés
dans la session du navigateur.

<a id="source-guide-utilisateur-complet-étape-4-génération"></a>
#### Étape 4 — Génération

Vérifiez le nombre de lignes et de scénarios. Selon les droits et la configuration, les actions
disponibles peuvent permettre de :

- télécharger `Revenue.xlsx`, globalement ou par scénario ;
- ouvrir l’explorateur, parcourir et modifier certaines cellules avant la sortie ;
- publier vers Neon puis demander l’actualisation du modèle Power BI.

**Important :** exporter un classeur et publier les prévisions sont deux opérations différentes.
La publication remplace le jeu actif du même mois selon les règles de l’application ; vérifiez la
période et les scénarios avant de confirmer.

**Sources de référence :** [page de facturation](<../src/app/(app)/facturation/page.tsx>),
[workspace de facturation](../src/modules/billing/workspace.tsx),
[étape Source](../src/modules/billing/ui/step-source.tsx),
[étape Paramètres](../src/modules/billing/ui/step-settings.tsx),
[étape Génération](../src/modules/billing/ui/step-generate.tsx),
[libellés français](../src/i18n/messages/fr/billing.json).

<a id="source-guide-utilisateur-complet-7-écritures-de-cut-off"></a>
### 7. Écritures de cut-off

Le module comprend une section **Accruals** pour les FAE et AAE, puis une section **Deferred
revenue** pour les PCA. Le mois de clôture se choisit dans l’en-tête de chaque section.

<a id="source-guide-utilisateur-complet-71-fae-et-aae"></a>
#### 7.1 FAE et AAE

1. Dans **Accruals**, vérifiez le mois et les lignes du brouillon.
2. Filtrez l’affichage sur toutes les lignes, **FAE** ou **AAE**.
3. Pour une FAE vide, le module peut reprendre les lignes du grand livre Pennylane. Selon la source
   disponible, il propose aussi de charger la base FAE Power BI/Neon, de reprendre une clôture
   précédente ou de partir de zéro.
4. Ajoutez ou modifiez les lignes dans la grille. Examinez les statuts, avertissements, montants et
   contrôles affichés.
5. Enregistrez le brouillon avant de générer une écriture.
6. Utilisez **Exporter** pour choisir l’export de saisie ou l’export de l’écriture. L’export de
   l’écriture est indisponible lorsque les contrôles requis ne sont pas satisfaits.
7. Pour préparer une écriture Pennylane, ouvrez l’étape **Écriture Pennylane**, relancez le contrôle
   des écritures existantes si nécessaire, puis examinez l’aperçu avant toute confirmation.

Le module vérifie notamment l’équilibre et la présence d’écritures existantes. Si Pennylane est en
lecture seule ou en simulation, la confirmation ne crée pas d’écriture réelle. Si les écritures sont
activées, la publication dans Pennylane est une opération comptable : ne la confirmez qu’après
validation de la période et du contenu par les responsables habilités.

<a id="source-guide-utilisateur-complet-72-pca"></a>
#### 7.2 PCA

1. Dans **Deferred revenue**, sélectionnez le mois.
2. Si une extraction est nécessaire, ouvrez le bloc de contrôle/extraction Pennylane.
3. Choisissez la fenêtre d’extraction proposée (36 mois par défaut), puis **Extraire les factures
   clients**. Une extraction interrompue peut afficher **Reprendre l’extraction** ; pendant son
   exécution, **Arrêter après ce lot** est proposé.
4. Examinez le résultat, les lignes retenues et les éléments mis en quarantaine.
5. Corrigez ou complétez la grille et consultez les contrôles PCA.
6. Enregistrez le brouillon, puis exportez la saisie ou l’écriture selon le besoin.
7. Pour une écriture Pennylane, suivez le même contrôle d’existence et le même aperçu que pour les
   autres écritures.

Les libellés peuvent afficher **Simulation** lorsqu’une écriture réelle n’est pas autorisée par la
configuration. Les exports Excel ne publient pas une écriture dans Pennylane.

**Sources de référence :** [page cut-off](<../src/app/(app)/cut-off/page.tsx>),
[workspace cut-off](../src/modules/cutoff/workspace.tsx),
[section Accruals](../src/modules/cutoff/ui/accruals-section.tsx),
[section PCA](../src/modules/cutoff/ui/pca-section.tsx),
[aperçu et publication](../src/modules/cutoff/ui/entry-panel.tsx),
[extraction PCA](../src/modules/cutoff/ui/pca-panel.tsx),
[libellés français](../src/i18n/messages/fr/cutoff.json).

<a id="source-guide-utilisateur-complet-8-factures-en-retard"></a>
### 8. Factures en retard

Le module présente les factures Pennylane échues et impayées, permet de renseigner la date de
paiement attendue et fournit un export Excel.

<a id="source-guide-utilisateur-complet-81-actualiser-et-trouver-une-facture"></a>
#### 8.1 Actualiser et trouver une facture

1. Ouvrez **Factures en retard**. La page affiche les indicateurs, l’ancienneté des retards et la
   date de la dernière synchronisation.
2. Choisissez **Actualiser** pour lancer une synchronisation incrémentale. Selon la configuration,
   une synchronisation peut également démarrer automatiquement lorsque les données sont à actualiser.
3. Pour une lecture complète, ouvrez **Plus d’actions**, puis choisissez **Resynchroniser tout**.
4. Utilisez les filtres **À traiter**, **Traité** ou **Toutes**, ainsi que la recherche par facture
   ou client.

Si Pennylane n’est pas configuré, la page indique que la synchronisation est indisponible. Contactez
un administrateur plutôt que de tenter de modifier la configuration depuis ce module.

<a id="source-guide-utilisateur-complet-82-saisir-et-valider-une-date-attendue"></a>
#### 8.2 Saisir et valider une date attendue

1. Cochez une ou plusieurs factures.
2. Pour proposer une date, utilisez l’une des règles **échéance + 30 j**, **+ 60 j**, **+ 90 j**,
   ou saisissez un délai personnalisé de 0 à 730 jours puis choisissez **Appliquer**.
3. Vous pouvez aussi modifier directement la cellule **Paiement attendu** : saisissez une date
   au format `jj/mm/aaaa` ou utilisez le calendrier.
4. Examinez les alertes, notamment les dates attendues antérieures au mois en cours.
5. Choisissez **Valider la sélection** pour enregistrer les changements.
6. Consultez l’historique d’une facture avec son bouton d’historique.

Une date modifiée reste une proposition jusqu’à sa validation. En cas de conflit, actualisez la
liste puis vérifiez de nouveau la facture avant de recommencer. Une facture soldée ou retirée pendant
le traitement doit également être actualisée.

**Exporter Excel** télécharge les lignes actuellement visibles après les filtres et la recherche.
La date attendue validée est ensuite disponible pour la lecture par Power BI.

**Sources de référence :** [page retards](<../src/app/(app)/retards/page.tsx>),
[workspace retards](../src/modules/overdue/workspace.tsx),
[table et saisie des dates](../src/modules/overdue/overdue-table.tsx),
[libellés français](../src/i18n/messages/fr/overdue.json).

<a id="source-guide-utilisateur-complet-9-base-clients"></a>
### 9. Base clients

La base distingue le **client final** (utilisateur du produit), le **client facturé** (entité à
laquelle la facture est envoyée) et la **ligne de facturation** qui les relie.

<a id="source-guide-utilisateur-complet-91-onglets-et-recherche"></a>
#### 9.1 Onglets et recherche

Les onglets sont :

- **Lignes de facturation** : recherchez un client, un code, un projet ou un produit ; filtrez par
  type de ligne, statut ou donnée manquante. Les colonnes comprennent notamment le client final,
  le client facturé, le code, la périodicité, la première facturation, la TVA et le délai ;
- **Clients finaux** : consultez les fiches et, pour les éditeurs, créez un client final ;
- **Clients facturés** : consultez les entités de facturation et, pour les éditeurs, créez-en une ;
- **Rapprochement** : examinez les doublons probables et les clients du MRR sans fiche ;
- **Import et construction** : construisez ou importez la base ;
- **Historique** : consultez les modifications enregistrées.

Les indicateurs en haut de page ouvrent également certains onglets ou filtrent les lignes à
compléter.

<a id="source-guide-utilisateur-complet-92-modifier-une-fiche-ou-une-ligne"></a>
#### 9.2 Modifier une fiche ou une ligne

1. Ouvrez l’onglet concerné et recherchez le client ou la ligne.
2. Ouvrez la fiche d’un client final ou facturé pour consulter ou modifier ses informations, alias
   et liens associés.
3. Dans **Lignes de facturation**, utilisez **Ajouter une ligne** pour ajouter une relation. Les champs
   d’identité comprennent le client final, le type (MRR ou PS), le code long, le code projet, le
   projet et le produit.
4. Les informations telles que la périodicité, la première facturation, la TVA, le délai, le client
   facturé et le statut peuvent être modifiées directement dans la grille lorsqu’elles sont
   disponibles.
5. Enregistrez puis vérifiez les indicateurs de données manquantes.

Le rapprochement n’effectue pas automatiquement les fusions. Une fusion de fiches est irréversible :
choisissez la fiche à conserver et vérifiez le récapitulatif avant confirmation.

<a id="source-guide-utilisateur-complet-93-construire-importer-et-exporter"></a>
#### 9.3 Construire, importer et exporter

- **Construire la base** utilise l’instantané Fact_Revenue et les autres sources disponibles pour
  créer ou enrichir les clients et lignes. Les valeurs déjà saisies ne sont pas écrasées par une
  relance de la construction.
- Le classeur Excel de référence peut être facultatif selon le parcours affiché.
- Dans le panneau Excel, choisissez **Exporter la base** pour récupérer le classeur, corrigez-le,
  puis **Importer** pour charger les données structurées. Les en-têtes français ou anglais sont
  reconnus par le traitement.
- Le fichier Excel est lu dans le navigateur ; ce sont les données structurées qui sont envoyées
  au serveur.

**Sources de référence :** [page clients](<../src/app/(app)/clients/page.tsx>),
[workspace clients](../src/modules/clients/workspace.tsx),
[grille de lignes](../src/modules/clients/ui/lines-grid.tsx),
[panneau de construction](../src/modules/clients/ui/build-panel.tsx),
[panneau Excel](../src/modules/clients/ui/excel-panel.tsx),
[guide de la base clients](../docs/base-clients.md),
[libellés français](../src/i18n/messages/fr/clients.json).

<a id="source-guide-utilisateur-complet-10-sources-de-données"></a>
### 10. Sources de données

La page **Sources de données** présente les statuts de Microsoft Entra ID, Power BI, Fact_Revenue,
Pennylane et de la base. Elle indique notamment la date et le volume du dernier instantané
Fact_Revenue lorsqu’il existe.

<a id="source-guide-utilisateur-complet-actualiser-les-factures"></a>
#### Actualiser les factures

Choisissez **Actualiser les factures** pour lancer l’actualisation Fact_Revenue lorsque le bouton
est affiché et que votre rôle le permet. La page affiche l’avancement ou un message de résultat.

<a id="source-guide-utilisateur-complet-exporter-une-table-power-bi"></a>
#### Exporter une table Power BI

Les exports proposés sont **Fact_Revenue** et **Fact_Revenue_Monthly**. Choisissez le bouton
correspondant et attendez la fin de la lecture avant d’utiliser le classeur téléchargé. Les données
sont lues dans Power BI et le classeur est produit dans le navigateur.

Un statut **Configuré** signifie qu’une configuration est détectée ; il ne garantit pas à lui seul
qu’un appel externe aboutira. Si un export échoue ou est interrompu, relancez-le. Si le problème
persiste, demandez à l’administrateur de vérifier l’accès Power BI.

**Sources de référence :** [page Sources de données](<../src/app/(app)/donnees/page.tsx>),
[exports Power BI](../src/modules/donnees/ui/powerbi-table-export.tsx),
[libellés français](../src/i18n/messages/fr/shell.json).

<a id="source-guide-utilisateur-complet-11-gestion-des-accès"></a>
### 11. Gestion des accès

Cette page est accessible uniquement aux administrateurs.

<a id="source-guide-utilisateur-complet-donner-ou-modifier-un-accès"></a>
#### Donner ou modifier un accès

1. Ouvrez **Gestion des accès**.
2. Dans **Donner un accès**, saisissez l’adresse e-mail professionnelle.
3. Le nom est facultatif. Choisissez le rôle **Lecteur**, **Éditeur** ou **Administrateur**.
4. Choisissez **Donner l’accès**.
5. Pour modifier un rôle existant, utilisez le sélecteur de rôle de la personne concernée.

<a id="source-guide-utilisateur-complet-révoquer-un-accès"></a>
#### Révoquer un accès

1. Dans la liste des personnes, choisissez **Révoquer** sur la ligne voulue.
2. Vérifiez l’adresse indiquée dans la confirmation.
3. Choisissez **Révoquer** pour confirmer, ou **Garder l’accès** pour annuler.

Un administrateur ne peut pas modifier ou révoquer son propre accès depuis cette page. Les
administrateurs définis par la configuration `ADMIN_EMAILS` sont verrouillés et ne se modifient pas
ici. Si le rôle d’une personne est défini par cette configuration, demandez à l’équipe technique.

**Sources de référence :** [page Accès](<../src/app/(app)/acces/page.tsx>),
[gestion des accès](../src/modules/admin/ui/access-manager.tsx),
[libellés français](../src/i18n/messages/fr/access.json).

<a id="source-guide-utilisateur-complet-12-prédiction-du-délai-de-règlement"></a>
### 12. Prédiction du délai de règlement

La page active présente un calcul rapide de délais par client et catégorie. Elle est distincte du
traitement durable de prédiction décrit dans certaines parties techniques du dépôt.

<a id="source-guide-utilisateur-complet-lancer-et-lire-un-calcul"></a>
#### Lancer et lire un calcul

1. Ouvrez **Prédiction du délai de règlement**.
2. La date d’arrêté est calculée automatiquement à partir de la dernière facture ou du dernier
   paiement réel dans Fact_Revenue ; aucune date n’est à saisir.
3. Si votre rôle le permet, choisissez **Calculer les délais**.
4. Examinez les indicateurs et le tableau **Résultats par client et catégorie**.
5. Lisez, pour chaque ligne, le délai estimé, la fourchette P25–P75, la méthode utilisée, le nombre
   de paiements historiques et, lorsqu’il existe, le motif du repli.
6. Choisissez **Exporter le tableau en Excel** pour télécharger le rapport.

Les estimations sont explicitement marquées **Estimations non publiées**. Ce parcours n’enregistre
ni ne publie de prédictions. Une page en lecture seule permet de consulter l’écran, mais pas de
lancer le calcul.

Si le calcul échoue, réessayez plus tard. Une absence de données ou de prévision publiée peut rendre
le rapport indisponible ; vérifiez l’actualisation Fact_Revenue et la publication de la Base de
facturation, ou demandez à un éditeur de vérifier ces sources.

**Sources de référence :** [page Prédiction](<../src/app/(app)/prediction/page.tsx>),
[workspace de calcul rapide](../src/modules/payment-prediction/ui/calculation-workspace.tsx),
[libellés français](../src/i18n/messages/fr/prediction.json).

<a id="source-guide-utilisateur-complet-13-erreurs-fréquentes-et-solutions-vérifiées"></a>
### 13. Erreurs fréquentes et solutions vérifiées

| Situation | Action recommandée |
|---|---|
| Connexion refusée ou interrompue | Réessayez avec le compte Microsoft professionnel. Si l’accès applicatif est refusé, demandez un rôle à un administrateur. |
| Bandeau « lecture seule » ou action désactivée | Demandez le rôle Éditeur à un administrateur si votre fonction nécessite la saisie ou la publication. |
| Import MRR/base de facturation illisible | Vérifiez le format accepté par le parcours, sélectionnez le bon classeur et réessayez. Pour l’import de la Base de facturation, seuls `.xlsx` et `.xlsm` jusqu’à 30 Mo sont annoncés. |
| Validation MRR bloquée | Consultez **Historique et contrôles** et traitez les contrôles bloquants avant de relancer la validation. |
| Génération de facturation bloquée | Retournez à **Vérification**, corrigez les anomalies bloquantes et vérifiez les compléments et le réglage de complétude. |
| Écriture de cut-off non générable | Enregistrez d’abord le brouillon, corrigez les contrôles bloquants et l’équilibre, puis relancez le contrôle Pennylane. |
| Pennylane indique lecture seule ou simulation | Aucune écriture réelle ne doit être attendue. Contactez l’administrateur ; ne tentez pas de contourner ce mode. |
| Synchronisation des retards en conflit | Actualisez la liste, vérifiez que la facture est toujours échue, puis refaites la saisie et la validation. |
| Date attendue signalée comme ancienne | Vérifiez la date avec l’équipe de recouvrement et corrigez-la avant validation si nécessaire. |
| Export Power BI en erreur ou interrompu | Relancez l’export. S’il échoue de nouveau, demandez la vérification des accès et de la configuration Power BI. |
| Calcul de délai indisponible | Vérifiez que Fact_Revenue est à jour et que les prévisions de facturation nécessaires sont publiées ; réessayez ou contactez un éditeur. |

Les noms précis des erreurs externes et la résolution de problèmes liés à un compte ou à des données
réelles dépendent de l’environnement ; ils ne sont pas vérifiables dans ce dépôt.

<a id="source-guide-utilisateur-complet-14-bonnes-pratiques"></a>
### 14. Bonnes pratiques

- Vérifiez le mois de clôture et le scénario avant de modifier, exporter ou publier des données.
- Distinguez toujours un **export Excel** d’un enregistrement ou d’une **publication**.
- Examinez les contrôles et les messages avant de confirmer une action comptable ou irréversible.
- En cas de conflit, rechargez les données avant de recommencer afin de ne pas écraser la saisie
  d’une autre personne.
- Ne transmettez jamais de mot de passe, jeton, clé API ou donnée client dans une demande de support.
- Pour signaler un incident, indiquez le module, le mois concerné, l’action effectuée et le message
  affiché, sans joindre de données confidentielles.

<a id="source-guide-utilisateur-complet-15-éléments-à-confirmer-et-captures"></a>
### 15. Éléments à confirmer et captures

Les éléments suivants n’ont pas pu être confirmés par observation de l’application :

- URL de production, configuration du compte Microsoft et parcours de connexion effectif ;
- apparence exacte des écrans et comportement des boutons dans un environnement connecté ;
- présence et volume des données de production, droits effectifs Power BI/Pennylane et résultats
  d’opérations réelles ;
- disponibilité de chaque action selon les rôles attribués dans l’environnement déployé ;
- vocabulaire métier attendu pour certains indicateurs et validations comptables.

Aucune capture n’est incluse : aucun écran réel n’a été accessible lors de cette analyse. Le dossier
`images/` n’est donc pas créé et aucune illustration fictive n’est utilisée. Des captures pourront
être ajoutées après une recette visuelle authentifiée, avec anonymisation des données personnelles.

<a id="source-guide-utilisateur-complet-16-sources-examinées"></a>
### 16. Sources examinées

Sources d’interface et de parcours consultées pour ce guide :

- Navigation et session : [registre des modules](../src/modules/registry.ts),
  [barre latérale](../src/components/shell/app-sidebar.tsx),
  [barre supérieure](../src/components/shell/topbar.tsx),
  [menu du compte](../src/components/shell/account-menu.tsx),
  [page de connexion](<../src/app/(auth)/login/page.tsx>),
  [layout authentifié](<../src/app/(app)/layout.tsx>).
- Pages et espaces de travail : pages MRR, facturation, cut-off, retards, clients, données, accès
  et prédiction, ainsi que leurs composants principaux listés dans chaque section.
- Libellés français : fichiers `src/i18n/messages/fr/{shell,mrr,billing,cutoff,overdue,clients,prediction,access}.json`.
- Référence fonctionnelle existante :
  [Analyse fonctionnelle et métier](./documentation_technique/03_Analyse_Fonctionnelle_Metier.md).

<a id="source-guide-utilisateur-complet-historique-du-document"></a>
### Historique du document

| Version | Date | Modifications |
|---|---|---|
| 1.0 | 7 décembre 2026 | Création du guide à partir des pages, composants et libellés français présents dans le code. Parcours non vérifiés dans une interface en fonctionnement ; captures non disponibles. |


---

<a id="source-09-rapport-coherence-rapport-de-cohérence-des-diagrammes"></a>
## Rapport de cohérence des diagrammes

**Date du contrôle :** 7 décembre 2026  
**Version documentaire :** 1.0  
**Périmètre :** sous-tâche 9 uniquement — diagrammes et cohérence documentaire  
**Résultat :** validé après corrections ; aucune modification du code applicatif

<a id="source-09-rapport-coherence-1-objet-et-méthode"></a>
### 1. Objet et méthode

Les diagrammes existants ont été confrontés aux routes Next.js, aux modules métier, aux schémas
Drizzle, aux scripts et aux configurations de déploiement. Les modèles de données denses ont été
répartis par domaine après un contrôle visuel de lisibilité. La comparaison a aussi porté sur les
documents [Architecture logicielle](./documentation_technique/02_Architecture_Software.md),
[Modèle de données](./documentation_technique/05_Modele_Donnees.md) et
[Guide utilisateur](./guide_utilisateur/Guide_Utilisateur_Complet.md).

La syntaxe des treize fichiers Mermaid a été validée par génération temporaire de SVG avec
`@mermaid-js/mermaid-cli` 12.2.0 (Mermaid 12.4.1) : **13 diagrammes générés, 0 échec lors du
contrôle final**. Les SVG de validation sont temporaires et ne sont pas des livrables ; les sources
`.mmd` restent les diagrammes éditables.

La première passe a détecté deux erreurs de syntaxe liées à des points-virgules dans des textes de
diagrammes. Elles ont été corrigées, puis l’ensemble a été régénéré avec succès.

Les modèles de données sont des vues synthétiques des tables et relations pertinentes ; ils ne
prétendent pas inventorier toutes les colonnes ni toutes les tables du schéma.

<a id="source-09-rapport-coherence-2-contrôle-des-diagrammes"></a>
### 2. Contrôle des diagrammes

| Diagramme | Vérification et corrections |
| --- | --- |
| [01 — Contexte](./diagrammes/architecture/01_context.mmd) | Échanges Entra, Power BI et Pennylane explicités dans les deux sens lorsque pertinent. Le worker est isolé du chemin HTTP et signalé comme optionnel, hors Vercel et désactivé par défaut. |
| [02 — Composants](./diagrammes/architecture/02_components.mmd) | Identifiants de sous-graphes et nœuds rendus distincts. Le proxy est limité aux pages ; les API portent leurs propres gardes, avec les routes cron et l’export Power BI par jeton. L’audit est présenté comme table de la base, non comme stockage autonome. |
| [03 — Déploiement](./diagrammes/architecture/03_deployment.mmd) | CI de validation séparée du workflow manuel de production. `vercel build --prod` et les migrations sont placés sur le runner GitHub ; le déploiement préconstruit arrive ensuite sur Vercel. Le cron déclenche la route, qui appelle elle-même les services et la base. |
| [04 — Séquences actives](./diagrammes/architecture/04_sequences.mmd) | Connexion, actualisation Fact_Revenue et calcul rapide sont distingués. Le calcul `/api/prediction/calculate` lit les sources et renvoie un rapport non publié ; il ne crée pas de job durable. |
| [05 — Prédiction durable](./diagrammes/architecture/05_sequence_prediction_durable.mmd) | Parcours séparé et conditionnel : création idempotente, job PostgreSQL, worker externe, lecture des sources et restitution. Les deux variables d’activation de l’espace et du backend sont indiquées comme désactivées par défaut. |
| [01 — Modèle MRR](./diagrammes/donnees/01_modele_conceptuel.mmd) | Versions, scénarios, lignes et valeurs ; références de version et de scénario recoupées avec le schéma. |
| [04 — Modèle clients](./diagrammes/donnees/04_modele_clients.mmd) | Deux rôles clients, alias, ligne de facturation et relations optionnelles recoupés avec les clés étrangères. |
| [05 — Modèle revenus](./diagrammes/donnees/05_modele_revenus.mmd) | Instantané Fact_Revenue et lignes ; run de publication de facturation et lignes. Les deux ensembles sont distincts dans la base. |
| [06 — Modèle retards](./diagrammes/donnees/06_modele_retards.mmd) | Facture, correction, journal et export ; associations signalées comme logiques, sans les faire passer pour des clés étrangères. |
| [07 — Modèle Pennylane](./diagrammes/donnees/07_modele_pennylane.mmd) | Factures, lignes et catégories, avec les clés étrangères composites réellement déclarées. |
| [08 — Modèle prédictif](./diagrammes/donnees/08_modele_prediction.mmd) | Run, job, événement, scénario et résultat ; clés composées du résultat et lien nullable vers le run préparé. |
| [02 — Flux de données](./diagrammes/donnees/02_flux_donnees.mmd) | Import Excel représenté comme lecture locale puis transmission de données structurées ; génération Excel côté navigateur. DAX, export HTTPS Power BI, synchronisation Pennylane et écritures protégées ont des sens de flux cohérents avec les routes. |
| [03 — Synchronisation Pennylane](./diagrammes/donnees/03_sync_pennylane.mmd) | Appel cron et lancement éditeur représentés comme alternatives. Le diagramme distingue pagination, reprise, détails de facture, clients, état final et retour incomplet à reprendre. |

<a id="source-09-rapport-coherence-3-éléments-de-traçabilité"></a>
### 3. Éléments de traçabilité

| Sujet | Sources principales vérifiées |
| --- | --- |
| Session, proxy et rôles | [`src/proxy.ts`](../src/proxy.ts), [`src/auth.config.ts`](../src/auth.config.ts), [`src/lib/server/session.ts`](../src/lib/server/session.ts) |
| Persistance et intégrations | [`src/lib/db/index.ts`](../src/lib/db/index.ts), [`src/app/api/fact-revenue/route.ts`](../src/app/api/fact-revenue/route.ts), [`src/app/api/powerbi/data/[dataset]/route.ts`](../src/app/api/powerbi/data/[dataset]/route.ts) |
| Prédiction rapide et durable | [`src/app/api/prediction/calculate/route.ts`](../src/app/api/prediction/calculate/route.ts), [`src/modules/payment-prediction/ui/calculation-workspace.tsx`](../src/modules/payment-prediction/ui/calculation-workspace.tsx), [`src/app/api/prediction/runs/route.ts`](../src/app/api/prediction/runs/route.ts), [`src/modules/payment-prediction/config.ts`](../src/modules/payment-prediction/config.ts), [`src/modules/payment-prediction/ui/access.ts`](../src/modules/payment-prediction/ui/access.ts), [`scripts/prediction-worker.ts`](../scripts/prediction-worker.ts) |
| Schémas représentés | [`src/lib/db/schema/mrr.ts`](../src/lib/db/schema/mrr.ts), [`src/lib/db/schema/clients.ts`](../src/lib/db/schema/clients.ts), [`src/lib/db/schema/shared.ts`](../src/lib/db/schema/shared.ts), [`src/lib/db/schema/billing.ts`](../src/lib/db/schema/billing.ts), [`src/lib/db/schema/overdue.ts`](../src/lib/db/schema/overdue.ts), [`src/lib/db/schema/pennylane-invoices.ts`](../src/lib/db/schema/pennylane-invoices.ts), [`src/lib/db/schema/payment-prediction.ts`](../src/lib/db/schema/payment-prediction.ts) |
| Synchronisation Pennylane | [`src/app/api/pennylane/invoices/sync/route.ts`](../src/app/api/pennylane/invoices/sync/route.ts), [`src/lib/integrations/pennylane/invoice-sync.ts`](../src/lib/integrations/pennylane/invoice-sync.ts) |
| Build, cron et déploiement | [`vercel.json`](../vercel.json), [`scripts/migrate.mjs`](../scripts/migrate.mjs), [workflow de validation](../.github/workflows/validate.yml), [workflow manuel de production](../.github/workflows/deploy-prod.yml) |

<a id="source-09-rapport-coherence-4-incohérences-corrigées"></a>
### 4. Incohérences corrigées

1. **Confusion entre calcul rapide et job durable.** Le guide utilisateur et la page active utilisent
   `/api/prediction/calculate`. La séquence auparavant intégrée à la séquence générale décrivait
   plutôt `/api/prediction/runs` et un worker. Les parcours sont maintenant séparés.
2. **Frontière CI / déploiement imprécise.** Le workflow de validation ne déploie pas. Le workflow
   manuel exécute `vercel build --prod`, qui applique la commande de build configurée, puis déploie
   l’artefact avec `vercel deploy --prebuilt --prod`.
3. **Flux Power BI incomplet.** L’export HTTPS est une requête entrante de Power BI vers l’API,
   distincte des requêtes DAX sortantes de l’application.
4. **Relations de données trop affirmatives.** Les clés d’association du module retards ne sont pas
   des clés étrangères dans le schéma Drizzle. Elles sont maintenant nommées comme rapprochements
   logiques. La relation optionnelle entre `billable_customer` et `billing_line` est reflétée.
5. **Appels de synchronisation montrés simultanément.** Cron et lancement manuel sont maintenant
   modélisés comme deux voies alternatives vers la route Pennylane.
6. **Identifiant Mermaid dupliqué.** Le diagramme de composants utilisait `Data` à la fois pour un
   sous-graphe et un nœud ; ces identifiants sont désormais séparés.

<a id="source-09-rapport-coherence-5-éléments-non-vérifiables-ou-volontairement-non-représentés"></a>
### 5. Éléments non vérifiables ou volontairement non représentés

- Les valeurs réelles des variables de production, la base Neon de production, les secrets et les
  droits effectifs sur Entra, Power BI et Pennylane n’ont pas été interrogés.
- L’existence d’un processus worker opérationnel n’est pas vérifiable dans le dépôt seul. Le code
  indique qu’il est refusé sur Vercel, exige une base PostgreSQL partagée et bloque l’exécution si le
  backend prédictif n’est pas activé.
- Le fonctionnement des échanges externes n’a pas été exécuté pendant cette vérification ; les
  flèches représentent les appels prévus par le code, non une disponibilité constatée des services.
- Aucun diagramme UML formel de cas d’utilisation ni diagramme de classes complet n’a été ajouté :
  les frontières vérifiables sont mieux décrites par les composants, les séquences et les modèles
  relationnels séparés par domaine. Les parcours métier détaillés restent décrits dans les documents
  fonctionnels et le guide utilisateur.
- Le point d’entrée documentaire `documentation/README.md`, prévu dans l’organisation générale du
  guide d’exécution, est absent. Sa création n’est pas incluse dans cette sous-tâche consacrée aux
  diagrammes et au rapport de cohérence ; à reprendre lors de la validation documentaire globale.
- Le rapport ne prétend pas que l’interface a été observée. La limitation de lancement et l’absence
  de captures réelles sont déjà signalées dans le guide utilisateur conformément au repli prévu par
  le guide d’exécution.

<a id="source-09-rapport-coherence-6-vérification-finale"></a>
### 6. Vérification finale

- Treize sources Mermaid présentes et rendues sans erreur lors de la passe finale.
- Les diagrammes sont reliés aux sources de code et aux documents concernés.
- Aucun test applicatif, build ou appel à un service externe n’était nécessaire pour cette tâche
  documentaire.
- Aucun code applicatif, test, dépendance du projet ou configuration de production n’a été modifié.
- Les livrables de la sous-tâche 9 sont limités aux diagrammes et documents cités dans ce rapport.

<a id="source-09-rapport-coherence-historique"></a>
### Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Contrôle de cohérence et validation des treize sources Mermaid. |


---

## Annexe — Sources complètes des diagrammes Mermaid


### Architecture

<a id="diagramme-01-context"></a>
#### 01_context

Source éditable : [`./diagrammes/architecture/01_context.mmd`](./diagrammes/architecture/01_context.mmd)

```mermaid
flowchart LR
    User["Utilisateur métier"]
    Admin["Administrateur"]
    Browser["Navigateur web"]
    App["Opencell Finance<br/>Next.js 16 / React 19"]
    Entra["Microsoft Entra ID"]
    Neon["Neon PostgreSQL"]
    PGlite["PGlite local"]
    Pennylane["Pennylane API v2"]
    PowerBI["Power BI / modèle sémantique"]
    Worker["Worker prédictif optionnel<br/>hors Vercel; désactivé par défaut"]

    User --> Browser
    Admin --> Browser
    Browser -->|HTTPS| App

    App -->|SSO OAuth / OpenID| Entra
    Entra -->|identité / jeton| App
    App <-->|SQL avec DATABASE_URL| Neon
    App <-->|mode local sans DATABASE_URL| PGlite
    App -->|requêtes DAX / API Power BI| PowerBI
    PowerBI -->|résultats DAX / états| App
    PowerBI -->|GET export HTTPS avec jeton, si activé| App
    App -->|JSON paginé des vues autorisées| PowerBI
    App -->|API v2; écritures protégées par configuration| Pennylane
    Pennylane -->|données synchronisées| App
    Worker <-->|PostgreSQL partagé| Neon
```

<a id="diagramme-02-components"></a>
#### 02_components

Source éditable : [`./diagrammes/architecture/02_components.mmd`](./diagrammes/architecture/02_components.mmd)

```mermaid
flowchart LR
    Browser["Navigateur"] --> Proxy["Proxy Next.js<br/>protège les pages; bypass /api"]
    Proxy --> UI["Layouts, Server Components<br/>et workspaces client"]
    UI --> Actions["Server Actions"]
    UI --> Routes["Route Handlers /api"]

    subgraph Application["Garde et logique applicative"]
        RoleGuards["requireUser / requireEditor / requireAdmin"]
        TokenGuards["Gardes dédiées<br/>CRON_SECRET / POWERBI_EXPORT_TOKEN"]
        Modules["Modules métier<br/>MRR · Facturation · Cut-off · Retards<br/>Clients · Prédiction · Admin · Données"]
    end

    Actions --> RoleGuards
    Routes -->|selon la route| RoleGuards
    Routes -->|routes dédiées| TokenGuards
    RoleGuards --> Modules
    TokenGuards --> Modules

    Modules --> Drizzle["getDb / Drizzle"]
    Drizzle --> Storage["Neon en production / PGlite en local<br/>tables métier et audit_log"]
    Worker["Worker prédictif optionnel<br/>hors Vercel"] -->|PostgreSQL partagé| Storage

    Modules --> Integrations["Clients d'intégration<br/>Microsoft · Power BI / DAX · Pennylane"]
    Proxy --> Entra["Microsoft Entra ID"]
    Integrations --> Entra
    Integrations --> PowerBI["Power BI"]
    Integrations --> Pennylane["Pennylane API v2"]
```

<a id="diagramme-03-deployment"></a>
#### 03_deployment

Source éditable : [`./diagrammes/architecture/03_deployment.mmd`](./diagrammes/architecture/03_deployment.mmd)

```mermaid
flowchart TD
    subgraph Validation["GitHub Actions — validation"]
        Checkout["Checkout"]
        Validate["Node.js 22<br/>lint / typecheck / tests / build"]
    end

    subgraph ManualDeployment["GitHub Actions — workflow manuel production"]
        Pull["Récupère la configuration Vercel production"]
        Build["vercel build --prod<br/>migrations puis pnpm build"]
        Deploy["vercel deploy --prebuilt --prod"]
    end

    subgraph Vercel["Production Vercel"]
        Next["Fonctions Next.js"]
        Cron["Cron toutes les 15 min<br/>/api/pennylane/invoices/sync"]
    end

    subgraph Local["Développement / tests"]
        NextLocal["Next.js local"]
        PGlite["PGlite local persistant"]
        Vitest["Vitest / PGlite en mémoire"]
    end

    subgraph External["Services externes"]
        Neon["Neon PostgreSQL"]
        Entra["Microsoft Entra ID"]
        PowerBI["Power BI"]
        Pennylane["Pennylane"]
    end

    subgraph OptionalWorker["Hors Vercel — composant optionnel"]
        Worker["Worker prédictif<br/>activation et PostgreSQL partagé requis"]
    end

    Checkout --> Validate
    Pull --> Build
    Build --> Deploy
    Deploy --> Next
    Build -->|applique les migrations| Neon
    Next --> Neon
    Cron -->|GET avec CRON_SECRET| Next
    Next --> Entra
    Next --> PowerBI
    Next --> Pennylane
    Worker <-->|DATABASE_URL partagé| Neon

    NextLocal --> PGlite
    Vitest -->|base de test éphémère| PGlite
```

<a id="diagramme-04-sequences"></a>
#### 04_sequences

Source éditable : [`./diagrammes/architecture/04_sequences.mmd`](./diagrammes/architecture/04_sequences.mmd)

```mermaid
sequenceDiagram
    actor U as Utilisateur
    participant B as Navigateur
    participant N as Next.js
    participant A as Auth.js
    participant E as Entra ID
    participant D as Drizzle / PostgreSQL
    participant P as Power BI

    U->>B: Ouvre une page
    B->>N: Requête HTTPS
    N->>A: Vérifie la session
    alt Session absente
        A-->>B: Redirection /login
        B->>E: Connexion Microsoft
        E-->>A: Profil tenant vérifié
        A-->>N: Session JWT
    end
    N->>D: Résout le rôle depuis app_user / ADMIN_EMAILS
    D-->>N: viewer / editor / admin / null
    N-->>B: Page ou écran refusé

    opt Actualisation Fact_Revenue
        B->>N: POST /api/fact-revenue
        N->>N: Vérifie le rôle éditeur et la configuration
        N->>E: Demande un jeton applicatif
        E-->>N: Jeton Power BI
        N->>P: Exécute la requête DAX
        P-->>N: Lignes Fact_Revenue
        N->>D: Enregistre l'instantané
        N-->>B: Progression NDJSON puis résultat
    end

    opt Calcul rapide du délai de règlement
        B->>N: POST /api/prediction/calculate
        N->>N: Vérifie éditeur, origine et entrée
        N->>D: Lit les sources disponibles
        D-->>N: Fact_Revenue et prévision publiée
        N->>N: Calcule le rapport par client
        N-->>B: Rapport sans autorisation de publication
    end
```

<a id="diagramme-05-sequence-prediction-durable"></a>
#### 05_sequence_prediction_durable

Source éditable : [`./diagrammes/architecture/05_sequence_prediction_durable.mmd`](./diagrammes/architecture/05_sequence_prediction_durable.mmd)

```mermaid
sequenceDiagram
    actor E as Éditeur
    participant B as Navigateur
    participant A as API Next.js
    participant D as PostgreSQL partagé
    participant W as Worker hors Vercel
    participant M as Artefact moteur approuvé

    Note over E,M: Parcours optionnel, PAYMENT_PREDICTION_ENABLED et PAYMENT_PREDICTION_WORKSPACE_ENABLED sont false par défaut.
    E->>B: Lance un run depuis l'espace prédictif activé
    B->>A: POST /api/prediction/runs
    A->>A: Vérifie rôle, origine, configuration et entrée
    A->>D: Crée ou retrouve le run et le job idempotent
    A-->>B: 202 QUEUED (ou run réutilisé)
    W->>D: Réclame un job avec bail
    W->>D: Lit les sources et met à jour la progression
    W->>M: Vérifie et exécute l'artefact
    M-->>W: Résultats
    W->>D: Enregistre état, archives et résultats
    B->>A: GET /api/prediction/runs/{runId} et /results
    A->>D: Lit l'état et les résultats autorisés
    D-->>A: Données du run
    A-->>B: Statut et résultats
```


### Modèle de données et flux

<a id="diagramme-01-modele-conceptuel"></a>
#### 01_modele_conceptuel

Source éditable : [`./diagrammes/donnees/01_modele_conceptuel.mmd`](./diagrammes/donnees/01_modele_conceptuel.mmd)

```mermaid
erDiagram
    MRR {
        uuid id PK
        text closing_month
    }
    MRR_VERSION {
        uuid id PK
        uuid mrr_id FK
        int revision
        text status
    }
    MRR_SCENARIO {
        uuid id PK
        uuid version_id FK
        text code
    }
    MRR_LINE {
        uuid id PK
        uuid version_id FK
        uuid scenario_id FK
    }
    MRR_VALUE {
        uuid line_id FK
        uuid version_id FK
        text month
        numeric amount
    }

    MRR ||--o{ MRR_VERSION : contient
    MRR_VERSION ||--o{ MRR_SCENARIO : contient
    MRR_VERSION ||--o{ MRR_LINE : contient
    MRR_SCENARIO ||--o{ MRR_LINE : regroupe
    MRR_LINE ||--o{ MRR_VALUE : valeurs
```

<a id="diagramme-02-flux-donnees"></a>
#### 02_flux_donnees

Source éditable : [`./diagrammes/donnees/02_flux_donnees.mmd`](./diagrammes/donnees/02_flux_donnees.mmd)

```mermaid
flowchart LR
    Browser["Navigateur / ExcelJS"]
    Workbook["Fichier Excel généré localement"]
    App["Opencell Finance"]
    Neon["Neon PostgreSQL"]
    PGlite["PGlite local"]
    PowerBI["Power BI"]
    Pennylane["Pennylane API"]
    Entra["Microsoft Entra"]

    Browser -->|Données structurées après lecture locale du classeur| App
    App -->|Données de page / résultats JSON| Browser
    Browser -->|Génération ExcelJS sans transfert du classeur| Workbook
    App <-->|SQL selon l'environnement| Neon
    App <-->|Mode local sans DATABASE_URL| PGlite

    App -->|Demande de jeton OAuth| Entra
    Entra -->|Identité / jeton applicatif| App
    App -->|DAX, actualisation et état| PowerBI
    PowerBI -->|Lignes DAX / états| App
    App -->|Stocke Fact_Revenue| Neon

    App -->|Requêtes API v2 paginées| Pennylane
    Pennylane -->|Factures / lignes / catégories / clients| App
    App -->|Miroirs et états de synchronisation| Neon
    App -->|Écritures seulement si les garde-fous le permettent| Pennylane

    PowerBI -->|GET export HTTPS avec bearer token| App
    App -->|Lit les vues autorisées| Neon
    App -->|Réponse JSON paginée| PowerBI
```

<a id="diagramme-03-sync-pennylane"></a>
#### 03_sync_pennylane

Source éditable : [`./diagrammes/donnees/03_sync_pennylane.mmd`](./diagrammes/donnees/03_sync_pennylane.mmd)

```mermaid
sequenceDiagram
    actor U as Éditeur
    participant C as Cron Vercel
    participant A as API sync Pennylane
    participant P as Pennylane API
    participant D as Neon PostgreSQL

    alt Cron planifié
        C->>A: GET avec CRON_SECRET
    else Lancement manuel
        U->>A: POST avec session éditeur et origine vérifiée
    end
    A->>A: Valide la configuration et la société
    A->>D: Charge le filigrane, le run et le curseur
    alt Run running
        A->>D: Reprend au curseur et à l'étape enregistrés
    else Nouveau run
        A->>D: Initialise une synchronisation incrémentale ou complète
    end
    loop Pages jusqu'à la limite de l'appel
        A->>P: GET /customer_invoices avec curseur
        P-->>A: Factures de la page
        A->>D: Insère ou met à jour les en-têtes
    end
    A->>P: GET /changelogs/customer_invoices
    P-->>A: Modifications et suppressions
    A->>D: Met à jour les factures concernées
    loop Factures dont les lignes doivent être relues
        A->>P: GET invoice_lines, categories et payments si pertinents
        P-->>A: Données détaillées
        A->>D: Remplace les détails de la facture en transaction
    end
    loop Clients Pennylane absents ou à relire
        A->>P: GET /customers/{id}
        P-->>A: Détails client
        A->>D: Insère ou met à jour le client
    end
    A->>D: Enregistre le curseur, l'état et les statistiques
    alt Synchronisation terminée
        A-->>C: complete = true
        A-->>U: complete = true
    else Budget de temps atteint
        A-->>C: complete = false, prochain appel reprend
        A-->>U: complete = false, rappeler la route
    end
```

<a id="diagramme-04-modele-clients"></a>
#### 04_modele_clients

Source éditable : [`./diagrammes/donnees/04_modele_clients.mmd`](./diagrammes/donnees/04_modele_clients.mmd)

```mermaid
erDiagram
    BILLABLE_CUSTOMER {
        uuid id PK
        text name
    }
    BILLABLE_CUSTOMER_ALIAS {
        uuid id PK
        uuid billable_customer_id FK
        text alias
    }
    END_CUSTOMER {
        uuid id PK
        uuid billable_customer_id FK
        text name
    }
    END_CUSTOMER_ALIAS {
        uuid id PK
        uuid end_customer_id FK
        text alias
    }
    BILLING_LINE {
        uuid id PK
        uuid end_customer_id FK
        uuid billable_customer_id FK
        text long_code
    }

    BILLABLE_CUSTOMER ||--o{ BILLABLE_CUSTOMER_ALIAS : aliases
    END_CUSTOMER ||--o{ END_CUSTOMER_ALIAS : aliases
    END_CUSTOMER ||--o{ BILLING_LINE : porte
    BILLABLE_CUSTOMER o|--o{ END_CUSTOMER : principal
    BILLABLE_CUSTOMER o|--o{ BILLING_LINE : remplacement
```

<a id="diagramme-05-modele-revenus"></a>
#### 05_modele_revenus

Source éditable : [`./diagrammes/donnees/05_modele_revenus.mmd`](./diagrammes/donnees/05_modele_revenus.mmd)

```mermaid
erDiagram
    FACT_REVENUE_SNAPSHOT {
        uuid id PK
        text dataset_id
        int row_count
    }
    FACT_REVENUE_LINE {
        uuid snapshot_id PK, FK
        text invoice_id PK
        text invoice_line_id PK
        int seq PK
    }
    BILLING_REVENUE_RUN {
        uuid id PK
        text closing_month
        text status
    }
    BILLING_REVENUE_LINE {
        uuid run_id FK
        int line_no
        text scenario
    }

    FACT_REVENUE_SNAPSHOT ||--o{ FACT_REVENUE_LINE : contient
    BILLING_REVENUE_RUN ||--o{ BILLING_REVENUE_LINE : publie
```

<a id="diagramme-06-modele-retards"></a>
#### 06_modele_retards

Source éditable : [`./diagrammes/donnees/06_modele_retards.mmd`](./diagrammes/donnees/06_modele_retards.mmd)

```mermaid
erDiagram
    OVERDUE_INVOICE {
        text company_id PK
        text invoice_id PK
    }
    OVERDUE_CORRECTION {
        text company_id PK
        text invoice_id PK
        date expected_date
        int revision
    }
    OVERDUE_DATE_CHANGE {
        bigint id PK
        text company_id
        text invoice_id
        int revision
    }
    OVERDUE_PAYMENT_DATE {
        text company_id PK
        text pennylane_invoice_id PK
        text invoice_line_id PK
        date expected_payment_date
    }

    OVERDUE_INVOICE ||--o| OVERDUE_CORRECTION : rapprochement_logique
    OVERDUE_INVOICE ||--o{ OVERDUE_DATE_CHANGE : historique_logique
    OVERDUE_INVOICE ||--o{ OVERDUE_PAYMENT_DATE : rapprochement_logique
```

<a id="diagramme-07-modele-pennylane"></a>
#### 07_modele_pennylane

Source éditable : [`./diagrammes/donnees/07_modele_pennylane.mmd`](./diagrammes/donnees/07_modele_pennylane.mmd)

```mermaid
erDiagram
    PENNYLANE_INVOICE {
        text company_id PK
        text invoice_id PK
        text customer_id
        text status
    }
    PENNYLANE_INVOICE_LINE {
        text company_id PK, FK
        text line_id PK
        text invoice_id FK
    }
    PENNYLANE_INVOICE_CATEGORY {
        text company_id PK, FK
        text invoice_id PK, FK
        text category_id PK
    }

    PENNYLANE_INVOICE ||--o{ PENNYLANE_INVOICE_LINE : contient
    PENNYLANE_INVOICE ||--o{ PENNYLANE_INVOICE_CATEGORY : porte
```

<a id="diagramme-08-modele-prediction"></a>
#### 08_modele_prediction

Source éditable : [`./diagrammes/donnees/08_modele_prediction.mmd`](./diagrammes/donnees/08_modele_prediction.mmd)

```mermaid
erDiagram
    PREDICTION_RUN {
        uuid id PK
        text scope_id
    }
    PREDICTION_JOB {
        uuid id PK
        uuid prepared_run_id FK
        text state
    }
    PREDICTION_EVENT {
        uuid run_id PK, FK
        text event_id PK
    }
    PREDICTION_EVENT_SCENARIO {
        uuid run_id PK, FK
        text event_id PK, FK
        text scenario PK
    }
    PREDICTION_RESULT {
        uuid run_id PK, FK
        text event_id PK, FK
        text scenario PK, FK
    }

    PREDICTION_RUN o|--o{ PREDICTION_JOB : run_prepare
    PREDICTION_RUN ||--o{ PREDICTION_EVENT : contient
    PREDICTION_EVENT ||--o{ PREDICTION_EVENT_SCENARIO : scenarios
    PREDICTION_EVENT_SCENARIO ||--o| PREDICTION_RESULT : resultat
```
