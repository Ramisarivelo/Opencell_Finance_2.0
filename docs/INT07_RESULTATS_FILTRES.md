# INT07 — Résultats explicables et filtres paginés

Date : 26/10/2026. Périmètre : correction des filtres INT06 puis consultation INT07 uniquement.

## Décision et limites

L'implémentation et les contrôles locaux sont terminés. Cette validation technique ne valide pas un modèle réel ni une publication. Le module reste désactivé par défaut, le menu reste « soon » et le garde serveur conserve `canLaunch: false` avec les blocages INT04/INT05. Aucun modèle, extraction réelle, migration distante ou publication n'a été exécuté pour INT07.

## 1. Correction INT06

Le workspace accueille une ligne de filtres avec :

- scénario : Tous les scénarios, BC ou SF ;
- une recherche globale unique : client, projet, code, facture, dates et autres attributs disponibles ;
- statut et méthode ;
- taille de page : 25, 50 ou 100 et réinitialisation.

La disposition s'adapte à la largeur du conteneur BIOS. BC reprend les alias de la base de facturation et Board Forecast ; SF reprend Sales Funnel(s). Les noms originaux restent affichés. Les anciens MC/WC et les scénarios non reconnus restent visibles dans Tous, sans être transformés en SF. Ces contrôles filtrent la consultation des résultats gelés : ils ne modifient ni l'extraction ni les entrées du modèle et ne lancent aucun calcul.

## 2. Lecture sécurisée et pagination

`GET /api/prediction/runs/[runId]/results` exige le rôle viewer et le périmètre de la session. L'identifiant public du job est distingué du run préparé canonique. Un job non terminé est refusé ; des résultats incohérents ou incomplets sont également refusés.

Les filtres sont validés strictement : paramètres inconnus ou dupliqués refusés, recherche limitée à 120 caractères sans caractères de contrôle, pagination bornée et pages de 25/50/100 lignes. La lecture SQL se fait dans une transaction en lecture seule avec une vue cohérente. LIMIT/OFFSET et ordre stable événement/scénario s'appliquent côté serveur ; une page hors limites est ramenée à la dernière page.

La recherche est littérale, insensible à la casse et paramétrée : `%` et `_` ne sont pas des jokers SQL. Elle couvre notamment les identifiants, attributs client/projet, catégories, codes, scénario, devise, montant brut avec point ou virgule, dates principales ISO et jj/mm/aaaa, méthode, statut et raisons. Les séparateurs de milliers ne sont pas normalisés. Une valeur absente n'est pas inventée.

Les réponses sont privées, sans cache, et ne renvoient ni archive source ni Date paid. Le contrôleur navigateur utilise uniquement GET, temporise la recherche, annule les demandes dépassées et empêche une ancienne réponse de remplacer la nouvelle. Les résultats périmés sont retirés pendant un changement de filtre ou après une erreur.

## 3. Explications métier

Le tableau présente client, projet, code projet, scénario, date de facture prévisionnelle, date de paiement estimée, statut, méthode, nombre de règlements historiques, montant HT et devise. Chaque ligne dispose d'un détail repliable : raisons reçues, méthode, support historique, délai estimé, dates/période source et versions du moteur/règles/variables.

La date attendue déjà présente dans la source est séparée de la date estimée. Un cas à revoir ou indisponible conserve une estimation absente ; aucune date source n'est utilisée pour masquer cette absence. Les intervalles et scores ne sont affichés que s'ils existent. Une confiance absente est « Non fourni », jamais zéro ; un score ou une probabilité de survie n'est pas présenté comme une garantie d'une date exacte.

L'invariance date/délai/méthode/statut entre scénarios est contrôlée sur l'ensemble du run avant filtrage et pagination. Un scénario masqué ne peut donc pas cacher une divergence. Les compteurs portent sur les événements distincts filtrés, et non sur leurs duplications entre scénarios. Les montants sont additionnés en décimal côté SQL, séparément par scénario et devise ; un groupe sans montant connu conserve un total absent.

## 4. Architecture

- `src/modules/payment-prediction/results-contracts.ts` : filtres, alias et DTO strict de lecture.
- `src/modules/payment-prediction/results.ts` : lecture transactionnelle, invariants, recherche, compteurs et pagination.
- `src/app/api/prediction/runs/[runId]/results/route.ts` : route GET authentifiée et limitée au périmètre.
- `src/modules/payment-prediction/ui/results-reader.ts` : lecture navigateur, temporisation et gestion des réponses dépassées.
- `ui/results-filters.tsx`, `ui/results-table.tsx`, `ui/results-workspace.tsx` : interface BIOS et explications ; montage dans `ui/workspace.tsx`.
- Traductions FR/EN dans `src/i18n/messages/*/prediction.json` ; erreurs explicites dans `ui/errors.ts`.

Le contrat moteur INT01 et ses résultats immuables ne sont pas modifiés. Aucun contrôle d'édition, export ou approbation INT08 n'est ajouté.

## 5. Contrôles exécutés

- 40 nouveaux tests INT07 : service SQL sur PGlite, contrats, route, lecteur asynchrone et rendu FR/EN.
- Régression ciblée finale : **271 tests réussis, 23 fichiers**.
- Régression applicative large : **827 tests réussis, 82 suites réussies et une suite MRR ignorée** faute de classeurs réels. Cette exécution précède uniquement la dernière retouche de disposition CSS et son assertion ; les 271 tests ciblés, le typage et Biome ont été rejoués après cette retouche.
- Typage TypeScript strict ciblé : réussi.
- Biome final : **16 fichiers contrôlés**, aucune correction restante.
- Couverture fonctionnelle : rôles/périmètres, recherche littérale et injection, alias, pagination/clamp, synthèses distinctes, montants/devises/absences, réponse asynchrone dépassée, différences job/run, résultats incomplets, divergence entre scénarios même masquée par BC.

Aucun fichier Python ou modèle n'a changé : la suite Python n'a pas été rejouée pour INT07. Les tests utilisent des fixtures synthétiques explicitement isolées ; elles ne prouvent aucune performance statistique réelle.

Reproduction avec les dépendances du projet :

```powershell
pnpm exec vitest run src/modules/payment-prediction src/i18n/messages.test.ts
pnpm test
```

Sur ce poste, les configurations temporaires `int06-regression.config.mjs`, `int03-full-regression.config.mjs` et `int06-tsconfig.json` dans `C:\Users\User1\Documents\Codex` résolvent les dépendances déjà installées du projet voisin Opencell_Finance, sans téléchargement. La vérification stricte ciblée ne remplace pas un build/une recette complète sur l'hébergement cible.

## 6. Recette navigateur

Un banc local isolé utilise les vrais composants et styles BIOS, avec réponses synthétiques et sans backend réel. Contrôles effectués : Tous puis SF, invariance de date BC/SF, recherche Review, détail d'un cas sans estimation ni confiance, puis réinitialisation. La dernière capture vérifie la ligne de filtres et les cinq indicateurs à largeur suffisante. Les polices locales de remplacement et ce banc ne constituent pas une recette Next.js/authentification déployée.

![Recette synthétique INT07 — aucune donnée ou prédiction réelle](INT07_APERCU_RESULTATS.png)

## 7. Blocages conservés avant activation

1. **INT04** : manifeste/artefact réellement approuvé et preuve de parité réelle encore attendus. Le rendu de résultats synthétiques ne les remplace pas.
2. **INT05** : recette sur PostgreSQL partagé, worker supervisé et hébergement cible encore à effectuer ; PGlite local n'est pas une base partagée entre processus.
3. Recette déployée avec sessions, rôles, périmètres et résultats autorisés réels, avant raccordement des preuves aux gardes d'exploitation.
4. **INT08 reste séparée** : aucune publication, export, modification d'estimation ou validation humaine n'est mise en service ici.

Conclusion : INT06 corrigée et INT07 techniquement contrôlée ; module non activé et publication non autorisée.
