# Sécurité et maintenance

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 7 du guide d'exécution

## Sommaire

- [1. Objet](#1-objet)
- [2. Authentification](#2-authentification)
- [3. Autorisations](#3-autorisations)
- [4. Protection des entrées](#4-protection-des-entrées)
- [5. Secrets et variables](#5-secrets-et-variables)
- [6. Protection des données](#6-protection-des-données)
- [7. Journalisation et erreurs](#7-journalisation-et-erreurs)
- [8. Maintenance](#8-maintenance)
- [9. Risques observables](#9-risques-observables)
- [10. Sources principales](#10-sources-principales)
- [Historique](#historique)

## 1. Objet

Ce document décrit les mécanismes de sécurité effectivement présents dans le dépôt,
les procédures de maintenance observables et les risques ou limites qui nécessitent
une validation technique.

Il ne transforme pas une recommandation en mesure déjà déployée.

## 2. Authentification

### 2.1 Microsoft Entra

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

### 2.2 Contournement local

`AUTH_DEV_BYPASS=1` crée un utilisateur administrateur local uniquement lorsque :

- `NODE_ENV !== "production"` ;
- `VERCEL` est absent ;
- l'indicateur vaut `1`.

Ce contournement n'est pas actif sur Vercel ni en production.

Source : `src/lib/server/env.ts`.

## 3. Autorisations

### 3.1 Rôles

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

### 3.2 Gestion des accès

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

### 3.3 Protection des routes

Deux couches existent :

1. proxy Next.js pour les pages ;
2. gardes serveur dans les layouts, Server Actions et routes API.

Les routes `/api` ne sont pas interceptées par le proxy Auth.js et doivent appliquer
leur propre protection. Cette règle est visible dans les routes Pennylane, Power BI,
authentification et prédiction.

## 4. Protection des entrées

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

## 5. Secrets et variables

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

## 6. Protection des données

### 6.1 Types de données

- montants en `numeric` exact ;
- conversions Decimal dans les calculs ;
- dates ISO sans fuseau pour les données métier ;
- JSON pour les états, snapshots et archives ;
- données chiffrées pour les archives prédictives ;
- journaux avant/après en JSON.

Source : `src/lib/core/money.ts`, `src/lib/core/dates.ts`,
`src/lib/db/schema/`.

### 6.2 Export et stockage

- les imports MRR sont lus dans le navigateur ;
- les exports sont générés dans le navigateur ;
- les réponses Power BI longues utilisent NDJSON ;
- les données d'intégration sont stockées en base ;
- aucune donnée personnelle n'est copiée dans la documentation.

### 6.3 Retention

`predictionRun.retentionMode` est par défaut `MANUAL_HOLD`.
Les publications MRR/facturation conservent les versions précédentes via le statut
`superseded` ou l'archivage.

Une politique globale de rétention, purge ou archivage des logs n'est pas identifiée
dans les sources examinées.

## 7. Journalisation et erreurs

### 7.1 Journal d'audit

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

### 7.2 Erreurs

Les erreurs applicatives sont :

- renvoyées sous forme de messages utilisateur ;
- différenciées pour l'authentification ;
- limitées dans les réponses d'intégration ;
- normalisées pour les prédictions ;
- affichées via Sonner côté utilisateur.

Les intégrations Pennylane limitent les détails HTTP ;
Power BI masque les détails sensibles ou tronque les messages trop longs.

### 7.3 Absences observées

Aucun outil APM, journal centralisé, alerte ni système de rotation des logs
n'est identifié dans les sources examinées.

Le mécanisme de diagnostic opérationnel en production reste à documenter/valider.

## 8. Maintenance

### 8.1 Organisation

- Next.js dans `src/app/` et `src/modules/` ;
- composants UI sous `src/components/` ;
- services sous `src/lib/` ;
- migrations sous `drizzle/` ;
- scripts d'exploitation sous `scripts/` ;
- documentation existante sous `docs/`.

### 8.2 Dépendances

Les versions sont déclarées dans `package.json` et verrouillées par `pnpm-lock.yaml`.
Le workflow CI installe avec `--frozen-lockfile`.

Risque :

- aucune procédure de mise à jour automatique des dépendances n'est identifiée ;
- les versions Python de `analyses/` sont séparées des dépendances Next.js.

### 8.3 Configuration par environnement

Le comportement est différent selon :

- `DATABASE_URL` / PGlite ;
- `VERCEL` / `VERCEL_ENV` ;
- `NODE_ENV` ;
- `AUTH_DEV_BYPASS` ;
- gardes Pennylane ;
- gardes prédictives ;
- environnement Power BI.

Les prévisualisations ignorent les migrations pour protéger la base de production.

### 8.4 Migrations

`scripts/migrate.mjs` :

- utilise `DATABASE_URL_UNPOOLED` ou `DATABASE_URL` ;
- ignore les migrations en prévisualisation ;
- lance `drizzle-kit migrate` ;
- nécessite Neon sur Vercel.

Les migrations sont générées par Drizzle dans `drizzle/`.
La procédure destructive ou rollback n'est pas complètement documentée dans le dépôt.

### 8.5 Sauvegarde et restauration

Aucune procédure automatisée de sauvegarde/restauration n'est identifiable dans
les scripts ou workflows examinés.

La sauvegarde Neon, les snapshots, la restauration et les tests de restauration
doivent être définis par l'équipe technique.

### 8.6 Tâches d'exploitation

Tâches confirmées :

- cron Pennylane toutes les 15 minutes ;
- synchronisation Pennylane par lots ;
- synchronisation des retards ;
- actualisation Fact_Revenue à la demande ;
- worker prédictif séparé ;
- export Power BI.

Aucune planification d'autres sauvegardes ou purges n'est identifiée.

### 8.7 Déploiement

- validation GitHub sur PR/push ;
- build Vercel ;
- déploiement production manuel préconstruit ;
- confirmation humaine requise ;
- migration Neon pendant le build.

Risques :

- `deploy-prod.yml` supprime `.git` avant le build Vercel ;
- les migrations sont appliquées au déploiement production ;
- aucun rollback applicatif automatique n'est décrit.

## 9. Risques observables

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

## 10. Sources principales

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

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Sécurité, maintenance et risques décrits à partir des sources disponibles. |
