# Analyse fonctionnelle et métier

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 3 du guide d'exécution  
**Statut :** comportements confirmés dans les pages, composants, Server Actions, routes API et moteurs présents

## Sommaire

- [1. Objet](#1-objet)
- [2. Statut des informations](#2-statut-des-informations)
- [3. Accès commun et droits](#3-accès-commun-et-droits)
- [4. Module MRR](#4-module-mrr)
- [5. Module Base de facturation](#5-module-base-de-facturation)
- [6. Module Cut-off](#6-module-cut-off)
- [7. Module Factures en retard](#7-module-factures-en-retard)
- [8. Module Base clients](#8-module-base-clients)
- [9. Module Sources de données](#9-module-sources-de-données)
- [10. Module Gestion des accès](#10-module-gestion-des-accès)
- [11. Module Prédiction du délai de règlement](#11-module-prédiction-du-délai-de-règlement)
- [12. Matrice de disponibilité](#12-matrice-de-disponibilité)
- [13. Erreurs transverses](#13-erreurs-transverses)
- [14. Sources examinées](#14-sources-examinées)
- [15. Contrôles de complétude](#15-contrôles-de-complétude)
- [16. Anomalies et points restant à confirmer](#16-anomalies-et-points-restant-à-confirmer)
- [Historique](#historique)

## 1. Objet

Ce document décrit les fonctions offertes par les modules accessibles de l'application,
leurs acteurs, leurs écrans, leurs actions, leurs données, leurs validations et leurs dépendances.

Les formulations sont fondées sur le code présent. Elles ne remplacent pas une validation métier
des montants, critères comptables ou procédures d'exploitation.

## 2. Statut des informations

- **Confirmé dans le code** : comportement directement visible dans une page, action, route ou moteur.
- **Confirmé dans l'interface** : constat seulement après lancement réel de l'application.
- **Déduit, à confirmer** : conséquence logique d'un traitement, sans validation métier indépendante.
- **Prévu mais non implémenté** : présence d'un registre ou d'un contrat sans parcours actif vérifié.
- **Non vérifiable** : dépendance externe ou procédure absente du dépôt.

Dans cette sous-tâche, aucun lancement navigateur n'a été effectué. Les parcours ci-dessous sont donc
confirmés dans le code, pas encore par une observation interactive de l'application.

## 3. Accès commun et droits

### 3.1 Acteurs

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

### 3.2 Connexion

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

## 4. Module MRR

### 4.1 Objectif

Gérer les prévisions de revenus récurrents par famille de clôture, version, scénario et ligne,
inclure les mouvements New, Upsell, Downsell, Churn et gérer les Professional Services.

Sources :

- `src/modules/registry.ts`
- `src/app/(app)/mrr/page.tsx`
- `src/modules/mrr/workspace.tsx`
- `src/modules/mrr/server/actions.ts`
- `src/modules/mrr/server/repository.ts`
- `src/lib/db/schema/mrr.ts`

### 4.2 Acteurs

- `viewer` : consulte les versions, lignes, PS, historique et exports ;
- `editor` : crée, importe, modifie, valide, duplique, renomme, archive ou supprime les brouillons ;
- `admin` : mêmes droits que l'éditeur.

### 4.3 Écrans et fonctionnalités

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

### 4.4 Entrées

- mois de clôture ;
- libellé de version ;
- classeur Excel pour l'import ;
- client, code projet, nom de projet, produit, fréquence et TVA ;
- mois d'effet, type de mouvement, montant et périmètre ;
- niveaux mensuels MRR ;
- montants PS par scénario, mois et projet ;
- note de validation.

### 4.5 Sorties

- versions DRAFT, VALIDATED ou ARCHIVED ;
- scénarios, lignes MRR, montants mensuels et PS ;
- KPI, pont mensuel et historiques ;
- journal des modifications ;
- avertissements négatifs ;
- classeur Excel.

### 4.6 Règles visibles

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

### 4.7 Scénarios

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

### 4.8 Dépendances

- Fact_Revenue pour les mois réels et les données initiales ;
- Power BI pour l'actualisation des faits ;
- base Neon/PGlite pour les versions ;
- module Facturation comme consommateur des versions validées.

### 4.9 Limites

- les règles exactes de chaque mouvement sont détaillées dans l'analyse des algorithmes ;
- l'interface n'a pas été observée directement dans cette sous-tâche ;
- la disponibilité effective de Fact_Revenue dépend de Power BI.

**Préconditions principales :** utilisateur autorisé, version existante et mois de clôture valide.

**Postconditions principales :** les versions et journaux sont persistés ; un brouillon reste modifiable,
tandis qu'une version validée ou archivée ne peut pas être supprimée comme un brouillon.

## 5. Module Base de facturation

### 5.1 Objectif

Construire une base de facturation prévisionnelle à partir d'un MRR validé ou d'un classeur MRR importé,
avec contrôles, compléments métier, scénarios, paramètres de délais et publication Neon.

Sources :

- `src/modules/billing/workspace.tsx`
- `src/modules/billing/actions.ts`
- `src/modules/billing/actions-publish.ts`
- `src/modules/billing/ui/steps.ts`
- `src/modules/billing/engine/forecast/generate.ts`
- `src/modules/billing/engine/forecast/engine.ts`

### 5.2 Acteurs

- `viewer` : charge les sources, calcule à l'affichage et exporte le classeur ;
- `editor` : complète les données, modifie les lignes et publie ;
- `admin` : mêmes droits que l'éditeur.

### 5.3 Assistant en quatre étapes

1. **Source** : choisir une version MRR validée ou importer un classeur ;
2. **Contrôles** : examiner les erreurs, avertissements et points à compléter ;
3. **Réglages** : choisir les scénarios, le mode de délai et le mode strict ;
4. **Génération** : examiner, éditer, exporter et éventuellement publier.

### 5.4 Entrées

- classeur MRR ou identifiant de version ;
- mois de clôture ;
- scénarios disponibles ;
- délai par client, modèle ou global ;
- mode strict activé ou désactivé ;
- compléments manuels TVA, délai, catégorie, statut ou première facturation ;
- modifications ligne par ligne dans l'explorateur.

### 5.5 Sorties

- lignes de prévision ;
- erreurs et diagnostics ;
- classeur Excel par scénario ou consolidé ;
- publication dans une table de prévisions actives ;
- vue `billing_revenue_active` pour Power BI.

### 5.6 Règles visibles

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

### 5.7 Scénario nominal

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

### 5.8 Dépendances

- MRR ;
- base clients ;
- instantané Fact_Revenue ;
- historique de compléments ;
- Power BI pour la lecture de la vue active.

**Préconditions principales :** utilisateur autorisé, source chargée, mois de clôture valide et
calcul réalisable.

**Postconditions principales :** un export produit un classeur local ; une publication crée une
version active dans la table des revenus facturables. Ces deux sorties restent distinctes.

## 6. Module Cut-off

### 6.1 Objectif

Préparer, contrôler, enregistrer, exporter et publier les écritures PCA, FAE et AAE pour un mois de clôture.

Sources :

- `src/modules/cutoff/workspace.tsx`
- `src/modules/cutoff/actions.ts`
- `src/modules/cutoff/ui/`
- `src/modules/cutoff/core/`
- `src/modules/cutoff/engines.ts`
- `src/lib/db/schema/cutoff.ts`

### 6.2 Acteurs

- `viewer` : consulte les brouillons, lance les contrôles et extrait les données disponibles ;
- `editor` : sauvegarde, simule, prépare, génère et publie ;
- `admin` : mêmes droits que l'éditeur.

### 6.3 Écrans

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

### 6.4 Règles visibles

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

### 6.5 Scénarios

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

### 6.6 Dépendances

- Pennylane pour les factures, écritures et grand livre ;
- Fact_Revenue pour TVA et données d'accumulation ;
- Neon pour les brouillons, la validation FAE et les registres ;
- Power BI pour la lecture des accruals actifs.

### 6.7 Limites

- la publication effective dépend des paramètres Pennylane ;
- certains mécanismes historiques SharePoint ne sont pas décrits comme actifs ;
- la validité comptable doit être validée par le métier.

**Préconditions principales :** clôture valide, droits suffisants et source d'écritures disponible.

**Postconditions principales :** le brouillon est révisé et journalisé ; une publication complète
utilise le registre d'idempotence Pennylane et ne doit être comptée comme publiée qu'après confirmation.

## 7. Module Factures en retard

### 7.1 Objectif

Extraire les factures échues impayées depuis Pennylane, présenter leur solde et échéance,
permettre l'ajustement des dates de paiement attendues et alimenter la table Neon lue par Power BI.

Sources :

- `src/modules/overdue/workspace.tsx`
- `src/modules/overdue/actions.ts`
- `src/modules/overdue/rules.ts`
- `src/modules/overdue/validation.ts`
- `src/modules/overdue/sync.ts`
- `src/lib/db/schema/overdue.ts`

### 7.2 Acteurs

- `viewer` : consulte les factures, segments, historiques et synchronisation ;
- `editor` : synchronise, applique une règle ou saisit une date attendue, puis valide ;
- `admin` : mêmes droits que l'éditeur.

### 7.3 Écrans et actions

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

### 7.4 Règles visibles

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

### 7.5 Scénarios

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

### 7.6 Sorties

- liste des factures et segments ;
- date attendue ;
- journal des changements ;
- lignes dans la table Power BI ;
- classeur Excel local.

### 7.7 Dépendances

- Pennylane ;
- Neon ;
- Power BI ;
- fonctions horaires basées sur l'heure de Paris.

### 7.8 Limites

- une publication SharePoint/Power BI ancienne est marquée dépréciée dans le schéma ;
- la synchro active doit être confirmée par l'environnement Pennylane réel ;
- aucun lancement interface ni appel Pennylane n'a été effectué.

**Préconditions principales :** société Pennylane configurée, facture encore échue et révision locale connue.

**Postconditions principales :** la date attendue est conservée, journalisée et reprise dans
`overdue_payment_date` pour Power BI.

## 8. Module Base clients

### 8.1 Objectif

Maintenir une base regroupant les clients finaux, les clients facturés, les lignes de facturation,
les alias, les codes, la TVA, les fréquences et les premières facturations.

Sources :

- `src/modules/clients/workspace.tsx`
- `src/modules/clients/actions.ts`
- `src/modules/clients/core/`
- `src/modules/clients/server/repository.ts`
- `src/lib/db/schema/clients.ts`
- `docs/base-clients.md`

### 8.2 Acteurs

- `viewer` : consulte les fiches, lignes, rapprochements, historique et exports ;
- `editor` : crée/modifie/fusionne les fiches, les lignes et importe les données ;
- `admin` : mêmes droits que l'éditeur.

### 8.3 Onglets

- Lignes de facturation ;
- Clients finaux ;
- Clients facturés ;
- Rapprochement ;
- Import ;
- Historique.

### 8.4 Entrées

- noms normalisés, alias et dénominations légales ;
- trigrammes ;
- TVA, régime TVA, devise, délai de paiement ;
- pays, ville, notes ;
- code long SU/PS, code projet, produit ;
- fréquence, première facturation, statut ;
- fichiers Excel d'import.

### 8.5 Sorties

- fiches client final ;
- fiches client facturé ;
- lignes de facturation ;
- liste des doublons, rapprochements et écarts ;
- fichier Excel ;
- journal des modifications.

### 8.6 Règles visibles

- distingue explicitement client final et client facturé ;
- une ligne appartient à un client final ;
- une ligne peut définir un client facturé propre ;
- les alias sont normalisés par la fonction `norm` ;
- les clés alias sont uniques ;
- les noms ne doivent pas réécrire les versions MRR validées ;
- les lignes exposent les valeurs effectives et les points incomplets ;
- les modifications sont journalisées ;
- des tables legacy sont conservées en lecture seule pour migration/rappel.

### 8.7 Scénarios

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

### 8.8 Dépendances

- Fact_Revenue ;
- MRR ;
- facturation ;
- Pennylane ;
- historique legacy ;
- imports Excel.

**Préconditions principales :** utilisateur autorisé et identifiants uniques disponibles.

**Postconditions principales :** les fiches et lignes sont persistées, les alias sont indexés et
les modifications sont tracées dans le journal d'audit.

## 9. Module Sources de données

### 9.1 Objectif

Présenter l'état des connexions, actualiser l'instantané `Fact_Revenue` et exporter des tables Power BI.

Sources :

- `src/app/(app)/donnees/page.tsx`
- `src/modules/donnees/ui/powerbi-table-export.tsx`
- `src/components/shared/fact-revenue-refresh-button.tsx`
- `src/app/api/fact-revenue/route.ts`
- `src/app/api/powerbi/export/route.ts`

### 9.2 Acteurs

- `viewer` : consulte l'état des connexions et lance les exports ;
- `editor` : actualise Fact_Revenue ;
- `admin` : mêmes droits que l'éditeur.

### 9.3 Actions

- consultation de Microsoft Entra ;
- consultation de la configuration Power BI ;
- consultation du dernier instantané Fact_Revenue ;
- consultation de Pennylane ;
- consultation de la base locale/Neon ;
- actualisation Fact_Revenue ;
- export d'une table Power BI autorisée.

### 9.4 Règles visibles

- l'actualisation est réservée aux éditeurs ;
- les exports utilisent un plan puis des partitions ;
- les classeurs sont générés côté navigateur ;
- les réponses longues utilisent NDJSON ;
- une table Power BI est autorisée uniquement si elle appartient à la liste blanche.

### 9.5 Limites

- l'état « configuré » indique une présence de configuration, pas la réussite d'une connexion réelle ;
- aucun appel externe n'a été effectué ;
- les droits Power BI ne sont pas vérifiables hors du compte configuré.

**Préconditions principales :** utilisateur autorisé et configuration Microsoft/Power BI présente.

**Postconditions principales :** l'instantané est actualisé dans Neon/PGlite ou le classeur est
produit dans le navigateur, selon l'action.

## 10. Module Gestion des accès

### 10.1 Objectif

Attribuer, changer ou retirer les rôles des utilisateurs Opencell Finance.

Sources :

- `src/app/(app)/acces/page.tsx`
- `src/modules/admin/actions.ts`
- `src/modules/admin/ui/access-manager.tsx`
- `src/lib/db/schema/access.ts`

### 10.2 Acteur

Administrateur uniquement.

### 10.3 Actions

- consulter les utilisateurs ;
- ajouter une adresse ;
- choisir `viewer`, `editor` ou `admin` ;
- changer le rôle d'un autre utilisateur ;
- révoquer un utilisateur ;
- vérifier les administrateurs verrouillés.

### 10.4 Règles visibles

- l'utilisateur ne peut pas modifier son propre rôle ;
- l'utilisateur ne peut pas se révoquer ;
- les administrateurs définis dans `ADMIN_EMAILS` sont verrouillés ;
- un compte Microsoft sans ligne d'accès reçoit un rôle nul ;
- chaque changement écrit dans `audit_log`.

### 10.5 Exceptions

- adresse invalide ;
- compte administrateur verrouillé ;
- tentative de modification propre ;
- utilisateur absent ;
- compte déjà configuré.

**Préconditions principales :** administrateur connecté et adresse d'utilisateur valide.

**Postconditions principales :** le rôle est persisté et audité ; une révocation prive immédiatement
l'adresse de son rôle applicatif dès sa prochaine résolution.

## 11. Module Prédiction du délai de règlement

### 11.1 Objectif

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

### 11.2 Acteurs

- `viewer` : consultation uniquement ;
- `editor` : peut lancer le calcul rapide ;
- `admin` : droits éditeur, plus accès technique aux fonctions T15 protégées.

### 11.3 Parcours actif dans la page

La page `/prediction` rend actuellement `ClientCalculationWorkspace`, pas le workspace durable
`PredictionWorkspace`. Le parcours actif permet :

- de lancer un calcul sans date d'arrêté ;
- d'obtenir automatiquement la dernière activité réelle ;
- d'afficher un rapport par client/catégorie ;
- d'exporter le rapport Excel ;
- d'afficher les méthodes utilisées ;
- d'afficher une date de clôture effective.

La réponse reste marquée `publicationAuthorized: false`.

### 11.4 Données d'entrée

- date d'arrêté optionnelle ;
- instantané Fact_Revenue ;
- facturation prévisionnelle publiée ;
- paiements historiques qualifiés.

### 11.5 Résultats

- délai médian global ;
- délai par client/catégorie ;
- méthode de routage ;
- intervalle éventuel ;
- nombre de paiements ;
- raison du repli ;
- export Excel.

### 11.6 Règles visibles

- sans date, la clôture est la dernière facture ou activité réelle disponible ;
- les lignes prévisionnelles doivent être postérieures à la clôture ;
- les paiements qualifiés sont limités à la date d'arrêté ;
- l'historique sans paiement qualifié bloque le calcul ;
- le routage peut sélectionner une médiane client, catégorie ou globale ;
- Cox peut être proposé dans certaines conditions d'évolution ;
- la réponse n'autorise pas la publication ;
- les erreurs liées à l'absence de factures, au manque de facturation publiée ou à une source modifiée
  sont traduites en messages utilisateur.

### 11.7 Préconditions

- utilisateur éditeur ;
- requête provenant de l'application ;
- instantané Fact_Revenue disponible ;
- facturation prévisionnelle publiée ;
- historique de paiements qualifié.

### 11.8 Postconditions

- affiche un rapport local ou Excel ;
- ne publie aucune prédiction ;
- ne modifie pas les données historiques ;
- ne lance pas le worker durable.

### 11.9 Parcours complet gardé

Le dépôt contient aussi un workspace durable avec jobs, archives, revue, export, suivi T15 et worker.
Ce parcours est distinct du calcul rapide actif :

- `PAYMENT_PREDICTION_ENABLED=false` par défaut ;
- `PAYMENT_PREDICTION_WORKSPACE_ENABLED=false` par défaut ;
- le worker refuse Vercel ;
- une base PostgreSQL partagée est exigée ;
- les configurations de modèle, règles, features, clés d'archives et manifestes doivent être fournies.

Ce parcours est donc **prévu mais non vérifié comme publié**. Il ne doit pas être présenté comme
une fonctionnalité opérationnelle disponible en production.

### 11.10 Limites

- les modèles statistiques détaillés sont hors périmètre de cette sous-tâche ;
- les notebooks constituent des travaux Data Science expérimentaux ;
- les résultats rapides ne constituent pas une publication ;
- la validité métier des seuils reste à confirmer.

## 12. Matrice de disponibilité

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

## 13. Erreurs transverses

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

## 14. Sources examinées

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

## 15. Contrôles de complétude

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

## 16. Anomalies et points restant à confirmer

### Confirmations requises auprès du métier

- signification comptable détaillée des écritures PCA, FAE et AAE ;
- seuils exacts de validation et de complétude de facturation ;
- politiques de retards, tranches d'ancienneté et dates de règlement ;
- signification opérationnelle des scénarios MRR et des méthodes de prédiction ;
- procédure de validation des exports et publications ;
- règles métier propres aux avoirs, prestations professionnelles et révisions.

### Non vérifiable sans environnement

- réussite réelle d'une connexion Entra, Pennylane, Power BI ou Neon ;
- présence effective des données dans les bases configurées ;
- comportement réel des imports Excel avec des jeux métier confidentiels ;
- fonctionnement des publications en environnement autorisé ;
- disponibilité effective du worker prédictif en production ;
- procédures humaines de sauvegarde, restauration, assistance et escalade.

### Anomalies documentaires à surveiller

- le nombre de modules de navigation est aligné avec le registre : huit entrées au total ;
- aucune entrée `soon` n'est actuellement enregistrée dans `src/modules/registry.ts` ;
- le module prédiction est enregistré comme `live` mais son parcours durable reste protégé par des gardes ;
- les anciennes données ou publications de retards marquées dépréciées ne doivent pas être décrites comme actives ;
- aucune capture d'interface n'a été produite : l'état « confirmé dans l'interface » reste non vérifié.

**Conclusion :** la sous-tâche 3 est substantielle et couvre les modules, acteurs, écrans, actions,
règles, scénarios, dépendances et limites définis par le guide. Les éléments non vérifiables sont
explicitement séparés des comportements confirmés dans le code.

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Analyse fonctionnelle des modules et consolidation des parcours vérifiables. |
