# Analyse de l'architecture logicielle

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 2 du guide d'exécution  
**Statut :** architecture déduite directement des sources TypeScript/Next.js présentes dans le dépôt
**Consolidation :** reprise dans les livrables 6 : [01_Presentation_Generale.md](./01_Presentation_Generale.md),
[03_Specifications_Fonctionnelles_Techniques.md](./03_Specifications_Fonctionnelles_Techniques.md)

## Sommaire

- [1. Objet et périmètre](#1-objet-et-périmètre)
- [2. Architecture générale](#2-architecture-générale)
- [3. Couches logicielles](#3-couches-logicielles)
- [4. Authentification, sessions et autorisations](#4-authentification-sessions-et-autorisations)
- [5. Flux principaux](#5-flux-principaux)
- [6. API internes](#6-api-internes)
- [7. Intégrations externes](#7-intégrations-externes)
- [8. Journalisation et gestion des erreurs](#8-journalisation-et-gestion-des-erreurs)
- [9. Modes d'exécution et déploiement](#9-modes-dexécution-et-déploiement)
- [10. Diagrammes disponibles](#10-diagrammes-disponibles)
- [11. Limites et éléments à approfondir](#11-limites-et-éléments-à-approfondir)
- [12. Vérification de complétude](#12-vérification-de-complétude-de-la-sous-tâche)
- [Historique](#historique)

## 1. Objet et périmètre

Ce document décrit l'architecture réellement mise en œuvre dans le dépôt Opencell Finance.
Il couvre le frontend, les couches serveur, les actions métier, les routes API, l'accès aux données,
l'authentification, les intégrations externes, les tâches planifiées, le worker de prédiction et les
modes de déploiement configurés.

Les conclusions sont limitées aux sources examinées. Aucune capacité externe n'est déclarée disponible
simplement parce qu'un connecteur est présent : la configuration effective n'a pas été consultée.

## 2. Architecture générale

### 2.1 Type d'application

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

### 2.2 Frontend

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

### 2.3 Backend et logique métier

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

## 3. Couches logicielles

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

### 3.1 Couche présentation

- React 19 et Next.js 16;
- composants client pour les interactions, formulaires, filtres, progression de lots et notifications ;
- Server Components pour les layouts et certaines pages ;
- Next Intl pour les messages français/anglais ;
- Sonner pour les erreurs et confirmations ;
- composants UI internes sous `src/components/ui/`.

### 3.2 Couche application

Les Server Actions exposées sous `"use server"` constituent une frontière applicative interne. Elles
appellent systématiquement `requireUser()` pour la lecture ou `requireEditor()`/`requireAdmin()`
pour les modifications, selon les domaines concernés.

Les Route Handlers sont utilisés pour les opérations longues, les flux NDJSON, les téléchargements,
les syncs programmées, les exports Power BI et les opérations prédictives.

Les routes API ne passent pas sous le proxy NextAuth : `src/proxy.ts` laisse explicitement les chemins
commençant par `/api` hors du proxy de page. Chaque route concernée doit donc appliquer sa propre garde.
Cette règle est visible dans les routes Pennylane, Power BI export/données et les routes de prédiction :
elles appellent explicitement une garde applicative ou un jeton, sans dépendre du proxy de page.

### 3.3 Couche domaine

Cette couche contient les moteurs, validations, transformations et repositories de `src/modules/`.
Elle utilise des types ISO pour les dates, `Decimal.js` ou des chaînes numériques pour les montants
et des schémas Zod pour valider les entrées à la frontière.

Le comportement réel varie selon les modules : certains calculs sont locaux au navigateur ou aux
Server Actions, tandis que d'autres exécutent des lots bornés côté serveur.

### 3.4 Couche données

Tout accès applicatif passe par `getDb()` dans `src/lib/db/index.ts`.

- avec `DATABASE_URL` : Neon serverless et pilote Drizzle PostgreSQL ;
- sans `DATABASE_URL` : PGlite local dans `.pglite/`, sauf mode mémoire pour les tests ;
- en local, le schéma est synchronisé automatiquement ;
- en production, les migrations du dossier `drizzle/` sont appliquées avant le build.

Le schéma est centralisé dans `src/lib/db/schema/index.ts`. Les modules possèdent chacun un fichier
de schéma : accès, facturation, clients, cut-off, MRR, retards, prédiction et factures Pennylane.

## 4. Authentification, sessions et autorisations

### 4.1 Authentification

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

### 4.2 Rôles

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

### 4.3 Protection des routes

Deux niveaux existent :

1. le proxy protège les pages et redirige les visiteurs non connectés ;
2. les layouts, Server Actions et routes API vérifient les rôles serveur.

Le proxy ne vérifie pas l'accès métier par module : il vérifie surtout la présence d'une session.
L'autorisation finale dépend des appels à `requireUser`, `requireEditor`, `requireAdmin` ou aux
équivalents prédictifs et Power BI.

Une exception confirme la séparation : le cron Pennylane est appelé sans session et contrôlé par
`CRON_SECRET`, avec garde bearer et longueur minimale. Le lancement manuel Pennylane exige un éditeur.

## 5. Flux principaux

### 5.1 Connexion

1. Le navigateur ouvre une page protégée.
2. `src/proxy.ts` redirige vers `/login` sans session.
3. Auth.js redirige vers Microsoft Entra ID.
4. Le callback vérifie le tenant.
5. Le layout applicatif récupère l'utilisateur avec `getCurrentUser()`.
6. Le rôle est résolu depuis `app_user` ou `ADMIN_EMAILS`.
7. Le layout autorise les composants ou affiche l'écran refusé.

### 5.2 Lecture ou modification MRR

1. La page MRR charge son workspace.
2. Une Server Action appelle `requireUser()` ou `requireEditor()`.
3. L'action lit ou modifie les tables MRR via Drizzle.
4. Les actions éditeur prennent l'e-mail Entra comme acteur du journal.
5. Le repository vérifie les révisions et applique les modifications.
6. Le résultat est renvoyé au composant client, qui rafraîchit l'interface.

### 5.3 Actualisation Fact_Revenue

1. Le composant client appelle `POST /api/fact-revenue`.
2. La route vérifie le rôle éditeur.
3. Elle résout la configuration Microsoft/Power BI.
4. Elle interroge le jeu de données avec DAX via Microsoft client credentials.
5. Elle diffuse une progression NDJSON.
6. Elle remplace ou crée l'instantané de lignes réelles dans Neon/PGlite.
7. Le navigateur affiche les avertissements et recharge les données serveur.

### 5.4 Extraction par lots

Plusieurs traitements sont conçus pour reprendre au-delà des limites Vercel :

- extraction PCA par `cutoff_extraction_job`;
- synchronisation des factures Pennylane par lots avec curseur;
- export Power BI par plan et partitions;
- synchronisation des retards par lots;
- worker de prédiction durable hors Vercel.

Le navigateur ou l'appelant suivant reprend l'exécution avec un identifiant ou un état persistant.

### 5.5 Job de prédiction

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

## 6. API internes

### 6.1 Server Actions

Les Server Actions sont utilisées pour les opérations métier intégrées à une page :

- MRR : création, édition, validation, archivage, historique ;
- facturation : lecture des sources, compléments, publication ;
- cut-off : brouillons, simulation, FAE, préparation et publication ;
- clients : CRUD, alias, fusions, import et construction ;
- retards : validation des dates, historique et simulation locale ;
- administration : attribution et révocation des accès.

### 6.2 Route Handlers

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

### 6.3 Inventaire des méthodes confirmées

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

## 7. Intégrations externes

### 7.1 Microsoft Entra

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

### 7.2 Power BI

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

### 7.3 Pennylane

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

### 7.4 Worker de prédiction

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

## 8. Journalisation et gestion des erreurs

### 8.1 Journal d'audit

La table `audit_log` conserve l'acteur, le module, l'action, l'entité, l'identifiant et les états
avant/après en JSON. Elle est alimentée notamment par MRR, facturation, cut-off, clients,
administration, Power BI et prédiction.

L'acteur de l'audit est l'e-mail Entra pour les actions utilisateur. Les actions locales du worker
reportent aussi des informations dans les repositories de prédiction.

Source : `src/lib/db/schema/shared.ts`.

### 8.2 Erreurs applicatives

- Zod produit des erreurs d'entrée invalides dans les Server Actions et les routes ;
- les erreurs métier sont retournées sous forme de message lisible dans certaines actions ;
- les Route Handlers retournent généralement JSON ou NDJSON avec le code HTTP approprié ;
- les routes prédictives normalisent les erreurs en objet `{ status, code, publicationAuthorized }`;
- les intégrations Pennylane et Power BI traduisent les statuts HTTP en messages utilisateur ;
- le frontend affiche les succès, avertissements et erreurs avec Sonner.

Le dépôt ne montre pas de système centralisé d'observabilité externe dans les sources examinées.
L'audit de base, les messages d'erreur, les états de jobs et les routes de statut constituent les
mécanismes visibles. Aucun niveau de journalisation central ou outil APM n'est identifié.

## 9. Modes d'exécution et déploiement

### 9.1 Développement local

- Next.js lancé par `pnpm dev`;
- PGlite local sans `DATABASE_URL`;
- schéma synchronisé automatiquement ;
- bypass Auth.js possible uniquement en local hors Vercel ;
- worker de prédiction impossible avec PGlite partagé.

### 9.2 CI

GitHub Actions exécute, sur Node.js 22 :

1. pnpm install avec verrou ;
2. Biome lint ;
3. génération des types Next.js puis TypeScript ;
4. Vitest ;
5. build Next.js.

Source : `.github/workflows/validate.yml`.

### 9.3 Production Vercel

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

### 9.4 Worker séparé

Le worker de prédiction est conçu pour tourner hors Vercel sur une machine disposant :

- de `DATABASE_URL` partagée avec l'application ;
- du moteur Python/artefacts approuvés ;
- des variables privées de prédiction ;
- du répertoire du worker et du référentiel clients.

Ce déploiement n'est pas décrit comme une nouvelle route ou fonction Vercel.

## 10. Diagrammes disponibles

- Vue contexte : `../diagrammes/architecture/01_context.mmd`
- Vue composants : `../diagrammes/architecture/02_components.mmd`
- Vue déploiement : `../diagrammes/architecture/03_deployment.mmd`
- Séquences des parcours actifs : `../diagrammes/architecture/04_sequences.mmd`
- Séquence du parcours prédictif durable optionnel : `../diagrammes/architecture/05_sequence_prediction_durable.mmd`

Ces fichiers Mermaid représentent uniquement des composants présents ou des relations directement
confirmées dans les sources. Le parcours prédictif durable est séparé du calcul rapide présenté dans
`/prediction`; ses deux drapeaux d'activation sont désactivés par défaut. Les éléments externes non
configurés restent nommés comme dépendances potentielles, sans déclaration de disponibilité effective.

## 11. Limites et éléments à approfondir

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

## 12. Vérification de complétude de la sous-tâche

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

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Analyse de l’architecture et mise à jour des contrôles de diagrammes après la sous-tâche 9. |
