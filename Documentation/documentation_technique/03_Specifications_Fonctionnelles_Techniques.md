# Spécifications fonctionnelles techniques

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date :** 7 décembre 2026  
**Statut :** spécifications dérivées du code et des livrables précédents

## Sommaire

- [1. Objet](#1-objet)
- [2. Termes](#2-termes)
- [3. Exigences transverses](#3-exigences-transverses)
- [4. Module MRR](#4-module-mrr)
- [5. Module facturation](#5-module-facturation)
- [6. Module cut-off](#6-module-cut-off)
- [7. Module retards](#7-module-retards)
- [8. Module clients](#8-module-clients)
- [9. Sources de données](#9-sources-de-données)
- [10. Gestion des accès](#10-gestion-des-accès)
- [11. Prédiction](#11-prédiction)
- [12. Exigences techniques non fonctionnelles](#12-exigences-techniques-non-fonctionnelles)
- [13. Interfaces, états et erreurs](#13-interfaces-états-et-erreurs)
- [14. Références](#14-références)
- [15. Historique](#15-historique)

## 1. Objet

Ce document consolide les exigences fonctionnelles et techniques réellement observables
dans l'application. Une exigence n'est pas une promesse : elle reste marquée selon sa
preuve dans le code.

## 2. Termes

- **Confirmé** : implémenté dans une page, une action, une route ou un moteur ;
- **Garde** : implémentation présente mais bloquée par la configuration ;
- **Non vérifié** : comportement non observé sans environnement ou interface.

## 3. Exigences transverses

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

## 4. Module MRR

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

## 5. Module facturation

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

## 6. Module cut-off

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

## 7. Module retards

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

## 8. Module clients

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

## 9. Sources de données

| ID | Exigence | Statut |
| --- | --- | --- |
| DAT-01 | Afficher l'état des connexions configurées. | Confirmé |
| DAT-02 | Actualiser Fact_Revenue depuis Power BI pour les éditeurs. | Confirmé |
| DAT-03 | Exporter les tables autorisées par plan/partition. | Confirmé |
| DAT-04 | Générer les classeurs côté navigateur. | Confirmé |
| DAT-05 | Séparer la base locale de la base Neon. | Confirmé |
| DAT-06 | Ne pas déclarer configuré comme disponible sans appel réel. | Confirmé |

Sources : `src/app/(app)/donnees/page.tsx`, `src/app/api/powerbi/`.

## 10. Gestion des accès

| ID | Exigence | Statut |
| --- | --- | --- |
| ACC-01 | Réserver la page aux administrateurs. | Confirmé |
| ACC-02 | Proposer les rôles viewer, editor, admin. | Confirmé |
| ACC-03 | Interdire l'auto-modification et l'autorevocation. | Confirmé |
| ACC-04 | Verrouiller les administrateurs configurés. | Confirmé |
| ACC-05 | Journaliser les changements d'accès. | Confirmé |

Sources : `src/modules/admin/`, `src/lib/server/access.ts`.

## 11. Prédiction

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

## 12. Exigences techniques non fonctionnelles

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

## 13. Interfaces, états et erreurs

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

## 14. Références

- [01_Presentation_Generale.md](./01_Presentation_Generale.md)
- [02_Architecture_Software.md](./02_Architecture_Software.md)
- [03_Analyse_Fonctionnelle_Metier.md](./03_Analyse_Fonctionnelle_Metier.md)
- [04_Algorithmes_Traitements.md](./04_Algorithmes_Traitements.md)
- [05_Modele_Donnees.md](./05_Modele_Donnees.md)
- [07_API_Integrations.md](./07_API_Integrations.md)

## 15. Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Première spécification consolidée |
