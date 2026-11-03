# Guide de correction — module de prédiction du délai de règlement

**Version :** 1.0 — 28/10/2026
**Périmètre :** application Opencell Finance BIOS, source PostgreSQL de la PR 25, entraînement Python dans `analyses/`, calcul de production TypeScript.

## 1. Objectif

Le module doit estimer la **date de paiement attendue** des factures prévisionnelles. Il ne renseigne jamais `Date paid`, qui reste la date réelle de paiement et demeure inconnue au moment de la prévision.

La production doit :

- lire l’historique réel depuis les instantanés Fact_Revenue, Pennylane et Legacy stockés dans PostgreSQL ;
- lire les factures prévisionnelles publiées dans `billing_revenue_active` ;
- appliquer la même estimation à un événement présent dans plusieurs scénarios ;
- afficher le délai, la fourchette P25–P75, la méthode et la fiabilité ;
- permettre un export Excel côté navigateur ;
- rester relançable, idempotente et sans publication comptable.

Les fichiers locaux, le téléversement de fichier et l’extraction Power BI directe sont hors du flux de production décrit ici. Ils peuvent rester des outils d’analyse ou de recette, mais ne doivent pas être requis par la page `/prediction`.

## 2. Règles métier à figer

### 2.1 Population

Une ligne est prévisible si elle appartient à la base de facturation publiée, si son scénario est `BC`, `SF`, `MC` ou `WC`, si elle est postérieure à l’arrêté choisi et si elle n’est pas déjà payée. Les lignes historiques servent uniquement à construire l’historique.

Le grain de calcul est **la facture ou l’événement métier**, jamais la ligne de facture. Une facture comportant plusieurs lignes ne doit compter qu’une fois dans l’historique, les comptes clients ou les métriques.

### 2.2 Méthode de référence

- **Au moins 5 paiements historiques qualifiés :** médiane du client, même si une tendance est détectée.
- **Moins de 5 paiements et comportement en évolution :** Cox, uniquement après validation de sa fuite temporelle, de sa parité et de sa performance sur ce périmètre.
- **Moins de 5 paiements sans évolution :** médiane de la catégorie de revenu si elle atteint le minimum d'observations, sinon médiane globale.
- **Échec ou indisponibilité de Cox :** repli sur la médiane de la catégorie de revenu seule si elle atteint le minimum d'observations, sinon sur la médiane globale.
- **Nouveau client sans historique :** repli sur la médiane de la catégorie seule, puis globale, avec fiabilité `faible` et raison lisible.

La règle métier d’évolution confirmée est calculée à l’arrêté, sans information future :

> calculer la différence entre la médiane des délais de paiement des factures émises dans les 365 jours précédant l’arrêté et la médiane de tous les délais connus à l’arrêté ; qualifier l’évolution si sa valeur absolue atteint **7 jours** et si au moins trois paiements sont observés dans la fenêtre récente.

La fenêtre récente est incluse dans l’historique global ; ce n’est pas une comparaison entre deux fenêtres disjointes. Un client de moins de cinq paiements qui n’a pas trois paiements récents n’est pas admissible à Cox. Ces règles sont versionnées et ne doivent pas être assouplies pour créer artificiellement une cohorte.

### 2.3 Repli par catégorie

Pour la mise en service initiale, le repli utilise la catégorie de revenu seule :

> **Revenue category**

Les conditions de paiement ne participent pas au regroupement. Les replis sont, dans l’ordre :

1. médiane client si au moins 5 factures payées sont observées à la date d’arrêté ;
2. médiane `Revenue category` si la catégorie atteint 5 factures payées ;
3. médiane globale si la catégorie est absente ou sous le seuil.

Le quantile est linéaire, équivalent à `numpy.quantile(..., method="linear")` : la position est `(n - 1) × p`, avec interpolation entre les observations voisines. P25, médiane et P75 utilisent la même population historique. Cox est actif pour le périmètre décrit en §2.2 (moins de cinq paiements, évolution d’au moins 7 jours, au moins trois paiements récents) ; ailleurs, les médianes s’appliquent.

### 2.4 Scénarios

L’événement commun est identifié par les informations disponibles avant scénario : client normalisé, projet/code, période et date d’émission prévue. Le scénario (`BC`, `SF`, `MC`, `WC`) ne doit pas modifier la date estimée. Les montants et les lignes restent propres à chaque scénario.

## 3. Architecture cible

```text
PostgreSQL BIOS
  ├─ instantanés Fact_Revenue / Pennylane / Legacy  ─┐
  └─ billing_revenue_active (Forecast BC/SF/MC/WC)    │
                                                       ▼
                         database-source.ts → normalisation → grain facture
                                                       ▼
                         calcul TypeScript (médiane / Cox / replis)
                                                       ▼
                         prediction_runs + prediction_results
                                                       ▼
                         /prediction : KPI, tableau client, filtres, export Excel
```

Python reste dans `analyses/` pour entraîner Cox et produire un artefact JSON versionné contenant : coefficients, courbe de survie de base, définition des variables, version et empreinte. La page de production ne doit pas lancer Python.

Pour Cox, le calcul TypeScript suit :

```text
S(t | x) = S0(t) ^ exp(β · x)
```

La date médiane est le premier jour où `S(t | x) ≤ 0,5`. Les bornes P25 et P75 sont extraites de la même courbe. Si la courbe n’atteint pas une borne, la prédiction est marquée indisponible et passe au repli documenté.

## 4. Contrat de données

### Historique

Champs minimum : identifiant facture, client, date de facture, date réelle de paiement, statut, catégorie de revenu, conditions de paiement et source. Les données doivent être filtrées à la date d’arrêté avant le calcul des variables.

### Forecast

Champs minimum : identifiant événement, client, scénario, date d’émission prévue, catégorie, conditions de paiement, projet/code et montant. `Date paid` peut être vide et doit le rester.

### Sortie

Chaque résultat doit contenir au minimum :

- client et identifiant événement ;
- scénario ;
- date de paiement attendue ;
- délai en jours ;
- P25 et P75 ;
- méthode (`médiane`, `Cox`, `repli catégorie × conditions`, `repli catégorie`, `global`) ;
- nombre de paiements historiques ;
- niveau de fiabilité ;
- raison du repli, si applicable ;
- version du modèle et date d’arrêté.

## 5. Sous-tâches d’implémentation

### T01 — Relecture et remise en ordre du dépôt

Relire la PR 25 et confirmer les contrats `database-source.ts`, les tables et le périmètre. Remettre par défaut `PAYMENT_PREDICTION_WORKSPACE_ENABLED=false`, le statut `soon`, puis retirer les artefacts temporaires, les annuaires clients générés et les registres contenant des données réelles. Déplacer `Forecast_delai_reglement/` vers `analyses/Forecast_delai_reglement/` selon la décision d’architecture.

**Validation :** dépôt propre, CI formatée, aucune donnée client réelle versionnée.

### T02 — Contrat métier et résolution des ambiguïtés

Faire valider le traitement des clients de moins de cinq paiements sans évolution et le seuil d’évolution en jours. Centraliser ces règles dans une configuration unique et versionnée.

**Validation :** décision Finance écrite dans la documentation et tests des cas limites.

### T03 — Grain facture et sources PostgreSQL

Implémenter la lecture par `database-source.ts`, normaliser `endCustomer`, dédupliquer au grain facture et inclure Legacy. Contrôler qu’une facture à plusieurs lignes ne compte qu’une fois.

**Validation :** contrôles de cardinalité, doublons et couverture des quatre scénarios.

### T04 — Reconstruction point-in-time et correction de Cox

Recalculer chaque variable avec les données antérieures à l’arrêté uniquement. Réentraîner Cox avec Legacy inclus. Mesurer Cox seulement sur les clients de moins de cinq paiements en évolution selon §2.2, puis le comparer à la médiane de catégorie seule (ou au global si la catégorie a moins de cinq observations) sur exactement les mêmes paiements observés.

**Validation :** zéro fuite temporelle, convergence, métriques MAE/MedAE/RMSE/biais et décision documentée si Cox n’apporte pas de gain.

### T05 — Artefact Cox et parité TypeScript/Python

Produire un JSON versionné contenant les coefficients, la survie de base, les variables, la version et le SHA-256. Implémenter la formule Cox en TypeScript et comparer les variables, les dates et les bornes aux sorties Python de `parity_reference.json`.

**Validation :** parité numérique dans une tolérance définie et aucune variable interdite.

### T06 — Sélecteur hybride et replis

Pour la mise en service initiale, router vers la médiane client dès cinq paiements ; sinon, utiliser la catégorie de revenu seule si elle a au moins cinq observations, puis la médiane globale. Normaliser le client avec `norm(endCustomer)` et ne pas dépendre d’un annuaire JSON. Les conditions de paiement et le segment détaillé ne modifient pas le repli. Cox est appelé pour le seul périmètre de §2.2, avec l’artefact `src/modules/payment-prediction/artifacts/cox-serving.json` ; si Cox ne peut pas calculer (variable manquante, courbe sans passage sous 0,5), le routage retombe sur la catégorie puis le global. La décision de l’activer est celle du responsable produit (30/10/2026) ; la mesure de Cox contre le repli sur son périmètre reste à archiver (T04) et doit être suivie chaque mois (T10).

**Validation :** tests des seuils client/catégorie, du repli global, de l’absence de Cox, de la normalisation client, du dédoublonnage des factures et de l’égalité entre scénarios. Le routage de production applique client → Cox (périmètre §2.2) → catégorie seule → global. Pour un même client, la ligne de synthèse d’une méthode Cox rapporte la médiane des estimations de ses factures, car Cox dépend de la date de facture.

### T07 — Fourchette P25–P75 et persistance

Brancher les bornes sur la même distribution que la médiane. Créer une table relançable et purgeable contenant date, client, délai, P25, P75, méthode, nombre de paiements et raison du repli. Aucun trigger de gel n’est nécessaire.

**Validation :** P25 ≤ médiane ≤ P75 et fourchette renseignée pour chaque estimation admissible.

### T08 — API et sécurité

Créer la route sécurisée avec `requireUser()`, rôle `editor`, durée maximale ≤ 300 secondes et idempotence par arrêté, version et empreinte des entrées. Ne publier aucune écriture comptable.

**Validation :** droits, reprise après erreur, relance d’un même arrêté et absence de doublons.

### T09 — Interface et export

Créer le bouton « Calculer les délais », les KPI clients couverts, la répartition par méthode et le délai médian global. Ajouter le tableau client avec méthode, délai, P25–P75, nombre de paiements et raison du repli. Générer l’Excel dans le navigateur. Appliquer ensuite les estimations aux factures de tous les scénarios et afficher les encaissements mensuels.

**Validation :** messages français, filtres fonctionnels, export complet et égalité de date entre scénarios.

### T10 — Suivi mensuel, migration et nettoyage

Le remplacement de `computePaymentDelays` dans la facturation et le cut-off est implémenté localement sous T06, avec le calcul partagé client → catégorie → global ; la validation Finance est confirmée par l'utilisateur, mais n'est pas archivée dans le dépôt. T10 porte désormais le suivi mensuel : comparer date prévue et date réelle par méthode, biais, écart moyen, couverture P25–P75 et dérive client. Après validation de T01–T09, supprimer le worker Python de production, `serving/`, T15, `readiness.ts`, les routes et variables `PAYMENT_PREDICTION_*` obsolètes ainsi que les tables `prediction_*` avec l’intégrateur. La projection des encaissements par mois/scénario reste un livrable distinct.

**Validation :** CI verte, tests Vitest complets, documentation à jour et décision d’activation signée.

## 6. Contrôles et critères de passage

Un passage est bloqué si l’un des contrôles suivants échoue :

- fuite d’information après l’arrêté ;
- date `Date paid` écrite pour un Forecast ;
- divergence de date entre scénarios d’un même événement ;
- doublon de facture ;
- P25, médiane ou P75 absente sans raison explicite ;
- Cox utilisé sur un profil hors périmètre ;
- absence de repli lorsque Cox échoue ;
- endpoint accessible sans authentification ou rôle autorisé ;
- export différent des lignes affichées ;
- données client réelles présentes dans Git.

La publication ne doit être autorisée qu’après validation de T01 à T10. La performance de Cox ne peut pas être déclarée suffisante uniquement parce que le modèle converge : elle doit dépasser le repli sur son périmètre exact et rester contrôlée sur une période indépendante.

## 7. Points à valider avant le code

1. Le seuil de 7 jours pourra être réévalué après observation réelle, sans modification implicite.
2. Pour la mise en service initiale, moins de cinq paiements entraîne le repli catégorie seule (5 observations minimum), puis global.
3. Le minimum de 5 observations pour le segment détaillé et la catégorie est fixé dans T02.
4. Le niveau P25–P75 est-il validé comme fourchette métier cible, avec une couverture proche de 50 % ?
5. La suppression des tables et routes historiques est-elle planifiée avec l’intégrateur PostgreSQL ?

T02 fige ces décisions ; T04 et T06 pourront les consommer sans redéfinir les seuils.
