# Analyse des API et intégrations

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 5 du guide d'exécution
**Consolidation :** configuration d'exploitation reprise dans
[06_Installation_Configuration.md](./06_Installation_Configuration.md).

## Sommaire

- [1. Objectif](#1-objectif)
- [2. API internes Next.js](#2-api-internes-nextjs)
- [3. API Microsoft Entra](#3-api-microsoft-entra)
- [4. API Power BI](#4-api-power-bi)
- [5. API Pennylane](#5-api-pennylane)
- [6. Authentification des intégrations](#6-authentification-des-intégrations)
- [7. Reprises et reprises concurrentes](#7-reprises-et-reprises-concurrentes)
- [8. Erreurs et statuts](#8-erreurs-et-statuts)
- [9. Limites non vérifiées](#9-limites-non-vérifiées)
- [10. Contrôles de complétude](#10-contrôles-de-complétude)
- [Historique](#historique)

## 1. Objectif

Ce document inventorie les API internes, les API externes, les paramètres,
les formats de réponse, les mécanismes d'authentification, les reprises
et les erreurs vérifiables dans le code.

Aucun secret ni valeur personnelle n'est reproduit.

## 2. API internes Next.js

Toutes les routes API sont sous `src/app/api/`.

### 2.1 Authentification

Route :

- `GET/POST /api/auth/[...nextauth]`

Implémentation :

- Handlers Auth.js ;
- fournisseur Microsoft Entra ;
- callback avec vérification du tenant ;
- session JWT 12 heures.

Source : `src/app/api/auth/[...nextauth]/route.ts`, `src/auth.config.ts`.

### 2.2 Actualisation Fact_Revenue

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

### 2.3 Prévision MRR

Route : `POST /api/mrr/forecast`

Garde :

- utilisateur éditeur ;
- `maxDuration = 300`.

Entrée : aucun corps confirmé.

Sortie : JSON indiquant les lignes prévisionnelles extraites.

Source : `src/app/api/mrr/forecast/route.ts`.

### 2.4 Extraction PCA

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

### 2.5 Synchronisation Pennylane des factures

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

### 2.6 Synchronisation des retards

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

### 2.7 Export Power BI depuis l'application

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

### 2.8 Export HTTPS pour Power BI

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

### 2.9 Actualisation Power BI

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

### 2.10 Prédiction rapide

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

### 2.11 Jobs prédictifs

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

## 3. API Microsoft Entra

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

## 4. API Power BI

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

## 5. API Pennylane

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

### 5.1 Endpoints connus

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

## 6. Authentification des intégrations

| Intégration | Identifiant | Secret |
| --- | --- | --- |
| Microsoft Entra | `TENANT_ID`, `CLIENT_ID` | `CLIENT_SECRET` |
| Power BI export HTTP | Aucun utilisateur | `POWERBI_EXPORT_TOKEN` |
| Cron Pennylane | Aucun utilisateur | `CRON_SECRET` |
| Pennylane | `PENNYLANE_COMPANY_ID` | `PENNYLANE_API_TOKEN` |
| Worker prédictif | ID privé et périmètre privé | Clés archives privées |

Les noms sont documentés dans `.env.example` sans valeurs.

## 7. Reprises et reprises concurrentes

### Pennylane

- GET retry sur 429/500/502/503/504 ;
- vérification des curseurs vus ;
- sauvegarde du step ;
- reprise incrémentale ;
- erreurs spécifiques à une facture isolées.

### PCA

- job persistant ;
- navigateur reprend jusqu'à complétion ;
- conflit optimiste en cas d'appel concurrent ;
- résultats lus par pages.

### Retards

- lot borné ;
- reprise au prochain appel ;
- suppression automatique des factures soldées ;
- conflit détecté sur l'exécution.

### Power BI

- reprise de 429/503 ;
- budget de reprise ;
- découpage DAX ;
- export planifié par partitions.

## 8. Erreurs et statuts

### Authentification

- 401 : session absente ou jeton invalide ;
- 403 : rôle insuffisant ou origine refusée ;
- 503 : intégration désactivée ou secret absent.

### Entrées

- 400 : JSON ou UUID invalide ;
- 413 : corps trop volumineux ;
- 415 : type de contenu incorrect ;
- 408 : lecture de corps dépassée.

### Intégrations

- 502 : incapacité à communiquer avec Power BI/Pennylane ;
- erreurs techniques traduites en messages utilisateur ;
- réponse brute limitée pour ne pas exposer un secret ou un document complet.

## 9. Limites non vérifiées

- aucun token réel n'a été utilisé ;
- aucune API distante n'a été interrogée ;
- aucune écriture Pennylane n'a été effectuée ;
- aucune actualisation Power BI n'a été déclenchée ;
- aucun endpoint Graph actif n'a été identifié ;
- la configuration effective reste inconnue ;
- les permissions Entra/Power BI/Pennylane ne sont pas vérifiables hors environnement.

## 10. Contrôles de complétude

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

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Inventaire des routes et intégrations à partir des implémentations présentes. |
