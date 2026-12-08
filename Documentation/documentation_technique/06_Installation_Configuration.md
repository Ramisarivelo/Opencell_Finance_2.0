# Installation et configuration

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date :** 7 décembre 2026  
**Terminal :** PowerShell ou terminal compatible sur Windows  
**Répertoire d'exécution :** racine du dépôt

## Sommaire

- [1. Prérequis confirmés](#1-prérequis-confirmés)
- [2. Installation des dépendances](#2-installation-des-dépendances)
- [3. Configuration locale](#3-configuration-locale)
- [4. Initialisation locale](#4-initialisation-locale)
- [5. Commandes vérifiées depuis les scripts](#5-commandes-vérifiées-depuis-les-scripts)
- [6. Vérifications après installation](#6-vérifications-après-installation)
- [7. Déploiement](#7-déploiement)
- [8. Dépannage](#8-dépannage)
- [9. Limites](#9-limites)
- [10. Références](#10-références)
- [11. Contrôles de complétude](#11-contrôles-de-complétude)
- [Historique](#historique)

## 1. Prérequis confirmés

### Application Web

- Node.js 22 en CI ;
- pnpm 12.11.2, déclaré dans `package.json` ;
- Git ;
- navigateur récent ;
- accès réseau pour l'installation et les intégrations ;
- Neon PostgreSQL pour un environnement partagé ;
- PGlite suffit pour le développement/test local.

### Optionnel

- compte Microsoft Entra configuré ;
- application Power BI ;
- société/token Pennylane ;
- environnement Python séparé pour les travaux Data Science ;
- worker séparé pour le module prédictif.

Lors de la sous-tâche 6, `node_modules` était absent et les commandes n'ont pas été exécutées comme
validation. Au contrôle final, ce répertoire est présent, mais aucune commande n'a été exécutée dans
cette sous-tâche ; sa présence ne vaut pas preuve de test ou de build.

## 2. Installation des dépendances

Depuis la racine du dépôt :

```powershell
corepack enable
pnpm install --frozen-lockfile
```

Le gestionnaire attendu vient de `package.json`.
Ne pas lancer `pnpm db:generate` sur une branche de module : les migrations sont
gérées par l'intégrateur selon les règles du dépôt.

## 3. Configuration locale

Créer `.env.local` à partir de l'exemple :

```powershell
Copy-Item .env.example .env.local
```

Ne jamais copier de secret réel dans Git.

### Base de données

Sans `DATABASE_URL`, l'application utilise PGlite dans `.pglite/`.

Avec une base partagée :

- `DATABASE_URL` ;
- `DATABASE_URL_UNPOOLED` pour les migrations directes si disponible.

Le worker prédictif exige une base PostgreSQL partagée ; il refuse PGlite.

### Authentification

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

### Power BI

Variables :

- `POWERBI_WORKSPACE_ID` ;
- `POWERBI_DATASET_ID` ;
- `POWERBI_EXPORT_TOKEN`.

Les identifiants Microsoft applicatifs sont les mêmes `TENANT_ID`, `CLIENT_ID`
et `CLIENT_SECRET`.

`POWERBI_EXPORT_TOKEN` est vide par défaut : l'export HTTP est désactivé.

### Pennylane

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

### Prédiction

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

## 4. Initialisation locale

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

## 5. Commandes vérifiées depuis les scripts

### Développement

```powershell
pnpm dev
```

### Lint

```powershell
pnpm lint
```

### Formatage

```powershell
pnpm format
```

### TypeScript

```powershell
pnpm typecheck
```

### Tests

```powershell
pnpm test
```

Vitest exécute les tests sous `src/**/*.test.ts` et `src/**/*.test.tsx`,
avec PGlite mémoire.

### Build

```powershell
pnpm build
```

### Serveur construit

```powershell
pnpm start
```

### Base

```powershell
pnpm db:migrate
pnpm db:studio
```

`pnpm db:generate` existe mais les migrations ne doivent pas être générées dans
une branche de module selon les instructions du projet.

### Diagnostics

```powershell
pnpm diagnose:fact-revenue
pnpm seed:versions
```

### Worker prédictif

```powershell
pnpm prediction:worker
```

Le worker refuse Vercel et exige PostgreSQL partagé.

## 6. Vérifications après installation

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

## 7. Déploiement

### CI GitHub

Le workflow `validate.yml` utilise Node.js 22 puis exécute :

```text
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

### Vercel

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

### Mise à jour de la base

Ne jamais supprimer ou remplacer la base sans sauvegarde.
Pour une migration ultérieure, vérifier une branche/sauvegarde Neon
avant toute migration destructrice.

## 8. Dépannage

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

## 9. Limites

- aucune dépendance n'a été installée dans le worktree d'audit ;
- aucune commande d'installation ou de build n'a été exécutée ;
- aucune migration n'a été appliquée ;
- aucun secret n'a été ajouté ;
- aucune valeur de production n'a été consultée.

## 10. Références

- `package.json`
- `.env.example`
- `next.config.ts`
- `drizzle.config.ts`
- `vercel.json`
- `.github/workflows/validate.yml`
- `.github/workflows/deploy-prod.yml`
- `docs/DEPLOIEMENT.md`

## 11. Contrôles de complétude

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

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Installation, configuration et commandes consolidées à partir des scripts du dépôt. |

**Conclusion des tâches 4 à 6 :**

- tâche 4 : les traitements et formules ont été rapprochés de leur implémentation ;
- tâche 5 : les structures de données, intégrations et endpoints ont été inventoriés ;
- tâche 6 : les documents de synthèse, spécifications et installation ont été consolidés ;
- aucune commande, migration, test, appel externe ou secret n'a été simulé comme réussi ;
- les éléments nécessitant l'environnement réel restent marqués non vérifiés.
