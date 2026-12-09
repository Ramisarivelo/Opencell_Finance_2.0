# Rapport de cohérence des diagrammes

**Date du contrôle :** 7 décembre 2026  
**Version documentaire :** 1.0  
**Périmètre :** sous-tâche 9 uniquement — diagrammes et cohérence documentaire  
**Résultat :** validé après corrections ; aucune modification du code applicatif

## 1. Objet et méthode

Les diagrammes existants ont été confrontés aux routes Next.js, aux modules métier, aux schémas
Drizzle, aux scripts et aux configurations de déploiement. Les modèles de données denses ont été
répartis par domaine après un contrôle visuel de lisibilité. La comparaison a aussi porté sur les
documents [Architecture logicielle](../documentation_technique/02_Architecture_Software.md),
[Modèle de données](../documentation_technique/05_Modele_Donnees.md) et
[Guide utilisateur](../guide_utilisateur/Guide_Utilisateur_Complet.md).

La syntaxe des treize fichiers Mermaid a été validée par génération temporaire de SVG avec
`@mermaid-js/mermaid-cli` 12.2.0 (Mermaid 12.4.1) : **13 diagrammes générés, 0 échec lors du
contrôle final**. Les SVG de validation sont temporaires et ne sont pas des livrables ; les sources
`.mmd` restent les diagrammes éditables.

La première passe a détecté deux erreurs de syntaxe liées à des points-virgules dans des textes de
diagrammes. Elles ont été corrigées, puis l’ensemble a été régénéré avec succès.

Les modèles de données sont des vues synthétiques des tables et relations pertinentes ; ils ne
prétendent pas inventorier toutes les colonnes ni toutes les tables du schéma.

## 2. Contrôle des diagrammes

| Diagramme | Vérification et corrections |
| --- | --- |
| [01 — Contexte](../diagrammes/architecture/01_context.mmd) | Échanges Entra, Power BI et Pennylane explicités dans les deux sens lorsque pertinent. Le worker est isolé du chemin HTTP et signalé comme optionnel, hors Vercel et désactivé par défaut. |
| [02 — Composants](../diagrammes/architecture/02_components.mmd) | Identifiants de sous-graphes et nœuds rendus distincts. Le proxy est limité aux pages ; les API portent leurs propres gardes, avec les routes cron et l’export Power BI par jeton. L’audit est présenté comme table de la base, non comme stockage autonome. |
| [03 — Déploiement](../diagrammes/architecture/03_deployment.mmd) | CI de validation séparée du workflow manuel de production. `vercel build --prod` et les migrations sont placés sur le runner GitHub ; le déploiement préconstruit arrive ensuite sur Vercel. Le cron déclenche la route, qui appelle elle-même les services et la base. |
| [04 — Séquences actives](../diagrammes/architecture/04_sequences.mmd) | Connexion, actualisation Fact_Revenue et calcul rapide sont distingués. Le calcul `/api/prediction/calculate` lit les sources et renvoie un rapport non publié ; il ne crée pas de job durable. |
| [05 — Prédiction durable](../diagrammes/architecture/05_sequence_prediction_durable.mmd) | Parcours séparé et conditionnel : création idempotente, job PostgreSQL, worker externe, lecture des sources et restitution. Les deux variables d’activation de l’espace et du backend sont indiquées comme désactivées par défaut. |
| [01 — Modèle MRR](../diagrammes/donnees/01_modele_conceptuel.mmd) | Versions, scénarios, lignes et valeurs ; références de version et de scénario recoupées avec le schéma. |
| [04 — Modèle clients](../diagrammes/donnees/04_modele_clients.mmd) | Deux rôles clients, alias, ligne de facturation et relations optionnelles recoupés avec les clés étrangères. |
| [05 — Modèle revenus](../diagrammes/donnees/05_modele_revenus.mmd) | Instantané Fact_Revenue et lignes ; run de publication de facturation et lignes. Les deux ensembles sont distincts dans la base. |
| [06 — Modèle retards](../diagrammes/donnees/06_modele_retards.mmd) | Facture, correction, journal et export ; associations signalées comme logiques, sans les faire passer pour des clés étrangères. |
| [07 — Modèle Pennylane](../diagrammes/donnees/07_modele_pennylane.mmd) | Factures, lignes et catégories, avec les clés étrangères composites réellement déclarées. |
| [08 — Modèle prédictif](../diagrammes/donnees/08_modele_prediction.mmd) | Run, job, événement, scénario et résultat ; clés composées du résultat et lien nullable vers le run préparé. |
| [02 — Flux de données](../diagrammes/donnees/02_flux_donnees.mmd) | Import Excel représenté comme lecture locale puis transmission de données structurées ; génération Excel côté navigateur. DAX, export HTTPS Power BI, synchronisation Pennylane et écritures protégées ont des sens de flux cohérents avec les routes. |
| [03 — Synchronisation Pennylane](../diagrammes/donnees/03_sync_pennylane.mmd) | Appel cron et lancement éditeur représentés comme alternatives. Le diagramme distingue pagination, reprise, détails de facture, clients, état final et retour incomplet à reprendre. |

## 3. Éléments de traçabilité

| Sujet | Sources principales vérifiées |
| --- | --- |
| Session, proxy et rôles | [`src/proxy.ts`](../../src/proxy.ts), [`src/auth.config.ts`](../../src/auth.config.ts), [`src/lib/server/session.ts`](../../src/lib/server/session.ts) |
| Persistance et intégrations | [`src/lib/db/index.ts`](../../src/lib/db/index.ts), [`src/app/api/fact-revenue/route.ts`](../../src/app/api/fact-revenue/route.ts), [`src/app/api/powerbi/data/[dataset]/route.ts`](../../src/app/api/powerbi/data/[dataset]/route.ts) |
| Prédiction rapide et durable | [`src/app/api/prediction/calculate/route.ts`](../../src/app/api/prediction/calculate/route.ts), [`src/modules/payment-prediction/ui/calculation-workspace.tsx`](../../src/modules/payment-prediction/ui/calculation-workspace.tsx), [`src/app/api/prediction/runs/route.ts`](../../src/app/api/prediction/runs/route.ts), [`src/modules/payment-prediction/config.ts`](../../src/modules/payment-prediction/config.ts), [`src/modules/payment-prediction/ui/access.ts`](../../src/modules/payment-prediction/ui/access.ts), [`scripts/prediction-worker.ts`](../../scripts/prediction-worker.ts) |
| Schémas représentés | [`src/lib/db/schema/mrr.ts`](../../src/lib/db/schema/mrr.ts), [`src/lib/db/schema/clients.ts`](../../src/lib/db/schema/clients.ts), [`src/lib/db/schema/shared.ts`](../../src/lib/db/schema/shared.ts), [`src/lib/db/schema/billing.ts`](../../src/lib/db/schema/billing.ts), [`src/lib/db/schema/overdue.ts`](../../src/lib/db/schema/overdue.ts), [`src/lib/db/schema/pennylane-invoices.ts`](../../src/lib/db/schema/pennylane-invoices.ts), [`src/lib/db/schema/payment-prediction.ts`](../../src/lib/db/schema/payment-prediction.ts) |
| Synchronisation Pennylane | [`src/app/api/pennylane/invoices/sync/route.ts`](../../src/app/api/pennylane/invoices/sync/route.ts), [`src/lib/integrations/pennylane/invoice-sync.ts`](../../src/lib/integrations/pennylane/invoice-sync.ts) |
| Build, cron et déploiement | [`vercel.json`](../../vercel.json), [`scripts/migrate.mjs`](../../scripts/migrate.mjs), [workflow de validation](../../.github/workflows/validate.yml), [workflow manuel de production](../../.github/workflows/deploy-prod.yml) |

## 4. Incohérences corrigées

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

## 5. Éléments non vérifiables ou volontairement non représentés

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

## 6. Vérification finale

- Treize sources Mermaid présentes et rendues sans erreur lors de la passe finale.
- Les diagrammes sont reliés aux sources de code et aux documents concernés.
- Aucun test applicatif, build ou appel à un service externe n’était nécessaire pour cette tâche
  documentaire.
- Aucun code applicatif, test, dépendance du projet ou configuration de production n’a été modifié.
- Les livrables de la sous-tâche 9 sont limités aux diagrammes et documents cités dans ce rapport.

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Contrôle de cohérence et validation des treize sources Mermaid. |
