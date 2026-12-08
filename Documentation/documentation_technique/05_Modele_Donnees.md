# Analyse des données, bases et intégrations

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 5 du guide d'exécution  
**Livrable complémentaire :** intégrations détaillées dans `07_API_Integrations.md`
**Consolidation :** synthèse reprise dans [01_Presentation_Generale.md](./01_Presentation_Generale.md),
[06_Installation_Configuration.md](./06_Installation_Configuration.md) et
[07_API_Integrations.md](./07_API_Integrations.md).

## Sommaire

- [1. Objet](#1-objet)
- [2. Sources de données](#2-sources-de-données)
- [3. Accès à la base](#3-accès-à-la-base)
- [4. Schéma global](#4-schéma-global)
- [5. Tables communes](#5-tables-communes)
- [6. Module MRR](#6-module-mrr)
- [7. Module facturation](#7-module-facturation)
- [8. Module clients](#8-module-clients)
- [9. Module cut-off](#9-module-cut-off)
- [10. Module retards](#10-module-retards)
- [11. Factures Pennylane](#11-factures-pennylane)
- [12. Module prédiction](#12-module-prédiction)
- [13. Imports et formats](#13-imports-et-formats)
- [14. Diagrammes](#14-diagrammes)
- [15. Limites](#15-limites)
- [16. Contrôles de complétude](#16-contrôles-de-complétude)
- [Historique](#historique)

## 1. Objet

Ce document décrit les sources de données, les schémas Drizzle, les principales tables,
leurs relations, leurs contraintes, les imports/exports et les flux de synchronisation
effectivement présents dans le dépôt.

Les structures sont distinguées comme suit :

- active dans le code ;
- vue destinée à Power BI ;
- lecture seule/migration ;
- dépréciée ou prévue pour suppression ;
- non vérifiée sans environnement de données.

## 2. Sources de données

### 2.1 Sources internes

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

### 2.2 Sources externes

| Source | Transport | État vérifiable |
| --- | --- | --- |
| Microsoft Entra ID | OpenID Connect pour le SSO ; OAuth2 client credentials pour les appels serveur | Implémenté |
| Power BI | API REST `Execute Queries`, actualisation, exports | Implémenté |
| Pennylane API v2 | API HTTPS JSON avec curseurs | Implémenté |
| Microsoft Graph | Transport Microsoft disponible | Utilisation active non identifiée |

## 3. Accès à la base

Tout accès applicatif passe par `getDb()`.

### 3.1 Production

Avec `DATABASE_URL`, `getDb()` crée un pool Neon serverless et un objet Drizzle avec
le schéma central `src/lib/db/schema/`.

### 3.2 Développement

Sans `DATABASE_URL`, PGlite utilise `.pglite/` ou une base mémoire.
Le schéma est synchronisé au premier accès. En production, les migrations du dossier
`drizzle/` sont appliquées avant le build.

Sources :

- `src/lib/db/index.ts`
- `drizzle.config.ts`
- `scripts/migrate.mjs`

## 4. Schéma global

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

## 5. Tables communes

### 5.1 `app_user`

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

### 5.2 `audit_log`

Journal append-only des actions.

Champs :

- `id`, `at`, `actor`, `module`, `action`, `entity`, `entityId`, `before`, `after`.

Source : `src/lib/db/schema/shared.ts`.

Les montants et données confidentiels ne doivent pas être copiés directement dans ce
document. Les détails avant/après sont stockés en JSON selon les modules.

### 5.3 Instantanés Fact_Revenue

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

### 5.4 `app_setting`

Paire clé/valeur JSON avec auteur et date de mise à jour.

Source : `src/lib/db/schema/shared.ts`.

## 6. Module MRR

### 6.1 Tables principales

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

### 6.2 Relations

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

### 6.3 Contraintes métier visibles

- révision pour le verrouillage optimiste ;
- statut dans les valeurs DRAFT/VALIDATED/ARCHIVED selon le repository ;
- clôture propre nullable à la version ;
- provenance des données réelles ;
- numéro de ligne de PS et montants en `numeric`.

### 6.4 Instantané prévisionnel

`fact_forecast_snapshot` et `fact_forecast_line` stockent uniquement les lignes prévisionnelles
de Fact_Revenue. Ils sont séparés de `fact_revenue_snapshot` pour éviter de mélanger réel
et prévisionnel.

Sources :

- `src/lib/db/schema/mrr.ts`
- `src/lib/integrations/powerbi/fact-forecast.ts`

## 7. Module facturation

### 7.1 Tables

| Table | Rôle |
| --- | --- |
| `billing_completion` | Compléments historiques du moteur |
| `billing_revenue_run` | Publication de lignes de facturation |
| `billing_revenue_line` | Une ligne par publication |
| `billing_revenue_active` | Vue active pour Power BI |

Source : `src/lib/db/schema/billing.ts`.

### 7.2 Relations

```text
billing_revenue_run 1 -> * billing_revenue_line
billing_revenue_run.status = active | pending | superseded
```

Contraintes :

- clé unique `(runId, lineNo)` ;
- clé étrangère vers le run avec suppression en cascade ;
- index par mois/statut ;
- les identifiants de publication sont des UUID.

### 7.3 Vue active

`billing_revenue_active` expose la dernière publication active par mois de clôture
et scénario. Elle contient les métadonnées du run et toutes les colonnes principales
de Revenue.

La vue est également une cible de la liste blanche Power BI.

## 8. Module clients

### 8.1 Modèle actuel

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

### 8.2 Modèle legacy

Le modèle `customer`/`customer_alias`/`customer_billing_line` reste en lecture
pour la migration. Il est encore référencé par les vues de compatibilité.

Ce modèle ne doit pas être réécrit comme source principale. Le code décrit les
nouvelles tables comme la base cible.

## 9. Module cut-off

### 9.1 Tables

| Table | Rôle |
| --- | --- |
| `cutoff_draft` | Brouillon PCA/FAE/AAE par mois |
| `pennylane_publication` | Idempotence des écritures Pennylane |
| `pennylane_read_cache` | Cache court des lectures |
| `cutoff_extraction_job` | État des extractions longues PCA |
| `fae_accrual` | Accruals FAE actifs ou superseded |

Source : `src/lib/db/schema/cutoff.ts`.

### 9.2 Contraintes

`cutoff_draft` utilise `(action, month)` comme clé primaire et `revision` comme
verrou optimiste.

`pennylane_publication.scope` est la clé d'idempotence.

`fae_accrual` utilise un `validationId`, une révision de brouillon et un état
actif/superseded. Les lignes précédentes ne sont pas supprimées.

### 9.3 Point d'intégration Power BI

`fae_accrual_active` est une vue dont les lignes actives alimentent Power BI.
Elle expose notamment le client, le code long, les montants, la TVA, les dates
et la date de paiement prévue.

## 10. Module retards

### 10.1 Tables actives

| Table | Rôle |
| --- | --- |
| `overdue_invoice` | Factures échues impayées en miroir Pennylane |
| `overdue_sync_state` | Filigrane, statut et état de reprise |
| `overdue_correction` | Date attendue retenue par facture |
| `overdue_date_change` | Journal additif des changements |
| `overdue_payment_date` | Point d'intégration Power BI |

Source : `src/lib/db/schema/overdue.ts`.

### 10.2 Relations et clés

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

### 10.3 Tables dépréciées

Les tables suivantes sont décrites comme dépréciées :

- `overdueExtraction` ;
- `overduePublication` ;
- `overduePublicationLock`.

La table `overdue_extraction` reste visible en base potentielle mais n'est plus la
source de synchronisation. `overduePublication` et son verrou ont été remplacés par
`overdue_payment_date`.

## 11. Factures Pennylane

### 11.1 Tables

| Table | Rôle |
| --- | --- |
| `pennylaneInvoice` | En-têtes de factures |
| `pennylaneInvoiceLine` | Lignes de facture |
| `pennylaneInvoiceCategory` | Catégories analytiques |
| `pennylaneCustomer` | Clients Pennylane |
| `pennylaneInvoiceSync` | État de synchronisation |

Source : `src/lib/db/schema/pennylane-invoices.ts`.

### 11.2 Relations

```text
(companyId, invoiceId) -> lignes
(companyId, invoiceId) -> catégories
(companyId, customerId) -> client
```

Les clés primaires sont doubles pour isoler les sociétés.

### 11.3 Champs sensibles

Les champs de montage incluent montants, TVA, dates, statuts, clients, identifiants
et réponses JSON brutes. Les secrets Pennylane ne sont pas stockés dans ces tables.

Les réponses brutes sont conservées dans `raw` pour les factures, lignes, catégories
et clients.

### 11.4 Synchronisation

Un run peut être :

- `incremental` depuis un filigrane ;
- `full` depuis toutes les factures ;
- `unfiltered` si Pennylane refuse le filtre.

Les étapes sont `list`, `changelog`, `lines`, `customers`, `done`.
Une reprise utilise `cursor`, `step` et un verrou optimiste.

Source : `src/lib/integrations/pennylane/invoice-sync.ts`.

## 12. Module prédiction

### 12.1 Tables principales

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

### 12.2 Contraintes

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

## 13. Imports et formats

### 13.1 Import MRR

Formats acceptés :

- `.xlsx` ;
- `.xlsm`.

Limite confirmée :

- 30 Mo ;
- SHA-256 du classeur ;
- lecture par ExcelJS dans le navigateur ;
- erreurs converties en diagnostics, pas en exception silencieuse.

Source : `src/modules/billing/engine/reader/read-mrr.ts`.

### 13.2 Import Excel clients

Le module clients importe des feuilles ou fichiers via les composants Excel.
La lecture est réalisée dans le navigateur.

Sources :

- `src/modules/clients/ui/excel-io.ts`
- `src/modules/clients/ui/excel-panel.tsx`

### 13.3 Export

Les exports sont générés côté navigateur avec ExcelJS. Les exports Power BI sont
réalisés en requêtes paginées ou en NDJSON pour éviter les limites Vercel.

## 14. Diagrammes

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

## 15. Limites

- aucune base de production n'a été interrogée ;
- aucun export réel n'a été exécuté ;
- aucune migration n'a été appliquée ;
- le contenu des jeux Excel privés n'a pas été consulté ;
- les enregistrements Power BI réels ne sont pas vérifiables ;
- les vues migrations doivent être contrôlées avec la base cible avant validation finale ;
- les tables dépréciées peuvent exister dans une base mais ne doivent pas être utilisées comme état actif.

## 16. Contrôles de complétude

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

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Modèle de données consolidé après rapprochement des diagrammes et des schémas. |
