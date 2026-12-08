# Présentation générale — Opencell Finance

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date :** 7 décembre 2026  
**Statut :** synthèse consolidée des sous-tâches 1 à 5

## Sommaire

- [1. Objet](#1-objet)
- [2. Public](#2-public)
- [3. Principales fonctions](#3-principales-fonctions)
- [4. Architecture synthétique](#4-architecture-synthétique)
- [5. Technologies principales](#5-technologies-principales)
- [6. Données principales](#6-données-principales)
- [7. Déploiement](#7-déploiement)
- [8. Sécurité synthétique](#8-sécurité-synthétique)
- [9. État vérifié](#9-état-vérifié)
- [10. Références documentaires](#10-références-documentaires)
- [11. Historique](#11-historique)

## 1. Objet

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

## 2. Public

- développeurs chargés de maintenir, installer et faire évoluer l'application ;
- utilisateurs financiers disposant d'un profil `viewer` ou `editor` ;
- administrateurs gestionnaires des accès ;
- responsables techniques intégrant Neon, Microsoft Entra, Power BI et Pennylane ;
- responsables métier validant les règles de facturation, cut-off, retards et prédiction.

## 3. Principales fonctions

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

Source : `src/modules/registry.ts` et [03_Analyse_Fonctionnelle_Metier.md](./03_Analyse_Fonctionnelle_Metier.md).

## 4. Architecture synthétique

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

- [02_Architecture_Software.md](./02_Architecture_Software.md)
- [../diagrammes/architecture/](../diagrammes/architecture/)

## 5. Technologies principales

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

## 6. Données principales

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

Le modèle complet est décrit dans [05_Modele_Donnees.md](./05_Modele_Donnees.md).

## 7. Déploiement

- hébergement prévu : Vercel, région `fra1` ;
- base : Neon PostgreSQL ;
- CI : GitHub Actions ;
- migrations : `scripts/migrate.mjs` avant le build de production ;
- prévisualisations : migrations ignorées ;
- exécution locale : PGlite ;
- cron : synchronisation Pennylane toutes les 15 minutes.

Sources : `vercel.json`, `.github/workflows/`, `docs/DEPLOIEMENT.md`.

## 8. Sécurité synthétique

- session Microsoft Entra avec JWT ;
- rôles `viewer`, `editor`, `admin` ;
- garde utilisateur sur les lectures ;
- garde éditeur/admin sur les modifications ;
- administrateurs de secours configurables ;
- secrets côté serveur ;
- exports externes protégés par jetons porteurs ;
- prédiction privée avec garde-fous multi-environnement.

Les mécanismes détaillés seront consolidés dans `08_Securite_Maintenance.md`.

## 9. État vérifié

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

## 10. Références documentaires

- [01_Audit_General_Projet.md](./01_Audit_General_Projet.md)
- [02_Architecture_Software.md](./02_Architecture_Software.md)
- [03_Analyse_Fonctionnelle_Metier.md](./03_Analyse_Fonctionnelle_Metier.md)
- [04_Algorithmes_Traitements.md](./04_Algorithmes_Traitements.md)
- [05_Modele_Donnees.md](./05_Modele_Donnees.md)
- [07_API_Integrations.md](./07_API_Integrations.md)

## 11. Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Première présentation consolidée |
