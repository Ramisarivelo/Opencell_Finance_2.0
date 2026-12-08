# Analyse des algorithmes et traitements

**Projet :** Opencell Finance  
**Version documentaire :** 1.0  
**Date d'analyse :** 7 décembre 2026  
**Périmètre :** sous-tâche 4 du guide d'exécution  
**Statut :** traitements vérifiés dans les fonctions TypeScript présentes
**Consolidation :** synthèse reprise dans [01_Presentation_Generale.md](./01_Presentation_Generale.md)
et [03_Specifications_Fonctionnelles_Techniques.md](./03_Specifications_Fonctionnelles_Techniques.md).

## Sommaire

- [1. Objet](#1-objet)
- [2. Principes numériques communs](#2-principes-numériques-communs)
- [3. Classification des mouvements MRR](#3-classification-des-mouvements-mrr)
- [4. Calcul mensuel du scénario MRR](#4-calcul-mensuel-du-scénario-mrr)
- [5. Régime de facturation récurrente](#5-régime-de-facturation-récurrente)
- [6. Génération de facturation prévisionnelle](#6-génération-de-facturation-prévisionnelle)
- [7. Délais de paiement du référentiel](#7-délais-de-paiement-du-référentiel)
- [8. Calcul PCA](#8-calcul-pca)
- [9. Calcul FAE](#9-calcul-fae)
- [10. Calcul AAE](#10-calcul-aae)
- [11. Date attendue des factures en retard](#11-date-attendue-des-factures-en-retard)
- [12. Prédiction rapide du délai de règlement](#12-prédiction-rapide-du-délai-de-règlement)
- [13. Hypothèses, seuils et limites](#13-hypothèses-seuils-et-limites)
- [14. Contrôles de complétude](#14-contrôles-de-complétude)
- [15. Sources principales](#15-sources-principales)
- [Historique](#historique)

## 1. Objet

Ce document reconstitue les principaux traitements techniques et les formules effectivement
implémentées dans Opencell Finance. Il distingue les règles de code, les exemples reproductibles,
les tests disponibles et les éléments encore non vérifiables.

Les nombres comptables sont représentés par `Decimal.js`. Les dates sont des chaînes ISO sans
fuseau. Aucun nombre JavaScript n'est utilisé comme source du calcul comptable.

## 2. Principes numériques communs

### 2.1 Montants

L'application utilise `Decimal.js` avec précision 40 et arrondi `ROUND_HALF_UP`.

Sources :

- `src/lib/core/money.ts`, fonctions `toDecimal`, `roundMoney`, `sum`
- `src/lib/core/money.ts`, constante `D`

Règle d'arrondi :

```text
rounded = Decimal(value).toDecimalPlaces(2, ROUND_HALF_UP)
```

Exemple :

```text
roundMoney("127200") = 127200.00
roundMoney("2.345")  = 2.35
```

Les montants négatifs suivent la même règle loin de zéro : `-2.5` devient `-3`.

Cas particuliers :

- chaîne vide → montant nul dans les fonctions de lecture ;
- booléen → valeur invalide ;
- nombre non fini → valeur invalide ;
- virgule française → convertie en point ;
- séparateurs d'espace → supprimés ;
- montant comptable dans la base → chaîne `numeric` ou chaîne décimale ;
- conversion vers `number` réservée à l'affichage ou aux graphiques.

### 2.2 Dates

Les dates métier sont au format `YYYY-MM-DD` et les mois `YYYY-MM`.

Sources :

- `src/lib/core/dates.ts`
- `diffDays`, `addDays`, `monthRange`, `lastDay`

La différence de jours utilise des jours calendaires depuis 1970-01-01 :

```text
diffDays(a, b) = epochDay(b) - epochDay(a)
```

Les mois sont parcourus arithmétiquement, sans Date locale. `addMonths` borne les dates à la fin
du mois lorsque `endOfMonth` est appelé.

## 3. Classification des mouvements MRR

### 3.1 Objectif

Classifier la variation mensuelle d'un code projet pour chaque scénario en :

- New ;
- Reactivation ;
- Upsell ;
- Downsell ;
- Churn ;
- Carry-over ;
- No MRR.

Source : `src/modules/mrr/engine/codes.ts`.

### 3.2 Entrées

Pour chaque code projet, scénario et mois :

- MRR agrégé du code ;
- MRR du même code au mois précédent ;
- mois courant ;
- premier mois d'apparition du code ;
- code, nom de projet et lignes du code.

### 3.3 Formules

```text
delta = MRR - PrevMRR
firstPeriod = premier mois où MRR > 0
isNewYear = année(mois) = année(firstPeriod)
```

Règle prioritaire :

1. si `isNewYear && MRR > 0` : New ;
2. si `MRR = 0 && PrevMRR > 0` : Churn ;
3. si `MRR > 0 && PrevMRR = 0 && !isNewYear` : Reactivation ;
4. si `delta > 0 && PrevMRR > 0` : Upsell ;
5. si `delta < 0 && MRR > 0` : Downsell ;
6. si `delta = 0 && PrevMRR > 0` : Carry-over ;
7. si `MRR = 0 && PrevMRR = 0` : No MRR ;
8. sinon : Downsell.

Source exacte : `classifyDax()` dans `src/modules/mrr/engine/codes.ts`.

### 3.4 Agrégation

Toutes les lignes ayant le même code normalisé sont agrégées mois par mois.
La normalisation ignore la casse, les espaces et les accents.

```text
MRR(code, mois) = Σ MRR(ligne, mois)
```

Le premier mois de l'horizon est considéré comme ouverture :

- MRR actif au mois d'ouverture → Carry-over ;
- MRR nul au mois d'ouverture → No MRR ;
- aucun mouvement historique n'est inventé.

### 3.5 Identité mensuelle

```text
Ouverture
+ New
+ Reactivation
+ Upsell
+ Downsell
+ Churn
= Clôture
```

Les écarts doivent s'annuler au centime près. Les fonctions `statusSplit`, `realMovements` et
`scaleSplit` conservent cette identité sur les lignes et sous-catégories.

Sources :

- `src/modules/mrr/engine/scenario.ts`
- `src/modules/mrr/engine/codes.ts`

### 3.6 Cas particuliers

- pendant l'année civile de création, toute variation est New, à la hausse comme à la baisse ;
- un code nul puis actif dans l'année suivante de création suit la règle Reactivation ;
- les reclassements internes entre lignes du même code sont séparés des mouvements réels ;
- les montants inférieurs au seuil EPS (`0.005`) ne constituent pas un mouvement significatif ;
- une série déjà active au premier mois de l'horizon ne reconstitue pas son historique.

### 3.7 Tests associés

Des tests existent dans :

- `src/modules/mrr/engine/codes.test.ts`
- `src/modules/mrr/engine/calculate.test.ts`
- `src/modules/mrr/engine/scenario.test.ts`
- `src/modules/mrr/engine/edit-dax.test.ts`
- `src/modules/mrr/engine/edit-shift.test.ts`

Ces tests n'ont pas été exécutés dans cette sous-tâche.

## 4. Calcul mensuel du scénario MRR

### 4.1 Objectif

Produire les ponts mensuels, contributions de lignes, mouvements, KPI annuels et revenus
professionnels d'un scénario.

Source : `src/modules/mrr/engine/scenario.ts`.

### 4.2 Entrées

- horizon de début et fin ;
- mois de clôture ;
- lignes MRR ;
- valeurs mensuelles ;
- lignes Professional Services ;
- liste des scénarios.

### 4.3 Déroulement

1. convertir l'horizon en liste de mois ISO ;
2. construire les séries par code projet ;
3. agréger les MRR mensuels ;
4. classifier les mouvements ;
5. ventiluer les écarts sur les lignes ;
6. calculer les mois du pont ;
7. calculer les contributions PS ;
8. produire les totaux annuels et les séries graphiques.

### 4.4 Formule du pont

Pour chaque mois :

```text
bridgeGap =
    ouverture
  + New
  + Reactivation
  + Upsell
  + Downsell
  + Churn
  - clôture
```

L'implémentation vise `bridgeGap = 0`.

### 4.5 Ventilation entre lignes

Un mouvement de code est ventilé en fonction de la contribution de chaque ligne.
Si l'écart net ne peut pas être affecté exactement à une ligne, la fonction répartit
les montants sur les lignes ayant le même signe puis conserve les écarts résiduels.

Cas particulier : en dehors d'un mouvement identifié, les écarts compensés sont rangés en
Upsell pour une hausse de ligne et Downsell pour une baisse.

### 4.6 Exemple synthétique

Code unique sur deux mois :

```text
janvier : MRR = 100
février : MRR = 150
```

Si le code apparaît en janvier dans son année de création :

```text
janvier = Carry-over au premier mois de l'horizon
février = New +50
```

Si janvier est la première activation hors historique, l'année de `firstPeriod` peut forcer
la classification New selon la règle du code.

## 5. Régime de facturation récurrente

### 5.1 Objectif

Déterminer la périodicité et l'ancrage d'une ligne de facturation.

Sources :

- `src/modules/billing/engine/frequency.ts`
- `src/modules/billing/engine/forecast/engine.ts`

### 5.2 Périodicités

| Libellé normalisé | Nombre de mois |
| --- | --- |
| monthly | 1 |
| quarterly | 3 |
| semi annual / semiannual | 6 |
| annual / yearly | 12 |

La normalisation utilise `norm`, qui ignore notamment la casse et les espaces significatifs.

### 5.3 Priorité de l'ancrage

Pour une ligne non mensuelle :

1. date `Start date` du format MRR v6 ;
2. date déduite d'une facture Fact_Revenue si compatible avec la périodicité ;
3. date manuelle enregistrée ;
4. aucun régime exploitable si aucune période cohérente n'est disponible.

Pour une périodicité mensuelle, l'ancrage peut être nul.

### 5.4 Ajout de mois avec ancrage

```text
addMonthsToDate(date, count)
```

Cette fonction prend le jour de la date, avance de `count` mois puis borne au dernier jour
du mois cible.

Exemple :

```text
31/01/2026 + 1 mois = 28/02/2026
31/01/2026 + 2 mois = 31/03/2026
```

## 6. Génération de facturation prévisionnelle

### 6.1 Objectif

Produire les lignes de facturation prévues à partir d'un MRR, des factures Fact_Revenue,
des compléments manuels et des paramètres de clôture.

Sources :

- `src/modules/billing/engine/forecast/generate.ts`
- `src/modules/billing/engine/forecast/engine.ts`
- `src/modules/billing/engine/reference/invoice-reference.ts`

### 6.2 Entrées

- source MRR ou classeur importé ;
- mois de clôture ;
- période de factures ;
- TVA ;
- délais de paiement ;
- scénarios ;
- mode strict ou incomplet ;
- compléments manuels ;
- horizon de sortie.

### 6.3 Résolution de la clôture

Ordre :

1. valeur explicitement passée ;
2. mois de clôture lu dans la source ;
3. erreur si aucune clôture valide n'est connue.

Format accepté :

```text
YYYY-MM
```

Une clôture illisible produit `INVALID_CLOSING` ; une clôture absente produit `CLOSING_UNKNOWN`.

### 6.4 Filtrage des scénarios

Les formats v6 et mrr_module utilisent les scénarios présents dans la source.
Les anciens formats peuvent utiliser les scénarios legacy BC, MC et WC.

### 6.5 Sélection des lignes publiées

Mode HT/incomplet :

```text
READY ou INCOMPLETE
```

Mode strict :

```text
READY
```

Les lignes `BLOCKED` ou `NOT_DUE` ne sont pas publiées selon les règles du moteur.

### 6.6 Calcul du montant HT

Le moteur utilise les montants réels mensuels, les mouvements récurrents et les Professional Services.
Pour une période intermédiaire, une hausse de MRR est facturée uniquement lorsque
`change > EPS`, avec `EPS = 0.005`.

```text
change = MRR(mois) - MRR(mois de début de période)
increaseFacturee = change > 0.005 ? change : 0
```

Une baisse en cours de période n'est pas remboursée par cette mécanique.

### 6.7 Arrondi

Chaque montant calculé est arrondi au centime avec `ROUND_HALF_UP` avant stockage ou export.

### 6.8 Calcul des jours de facture

Pour les factures à mois réels, l'origine peut être :

- première facture Fact_Revenue ;
- ancrage MRR ;
- valeur manuelle ;
- périodicité ou date de service.

Le moteur conserve les sources dans la décision pour expliquer comment l'ancrage ou le reclassement
a été résolu.

### 6.9 Tests associés

- `src/modules/billing/engine/forecast/engine.test.ts`
- `src/modules/billing/engine/forecast/generate.test.ts`
- `src/modules/billing/engine/reference/reclassify.test.ts`
- `src/modules/billing/engine/scenarios.test.ts`
- `src/modules/billing/engine/reader/read-mrr.test.ts`

Aucun test n'a été exécuté dans cette sous-tâche.

## 7. Délais de paiement du référentiel

### 7.1 Objectif

Calculer les médianes de délai client, catégorie ou globale à partir des factures réelles,
pour la facturation prévisionnelle et le module de prédiction rapide.

Source : `src/modules/payment-prediction/calculation.ts`.

### 7.2 Factures admissibles

Une facture historique est admissible si :

- la source est Legacy ou Pennylane ;
- elle possède un identifiant ;
- le client est renseigné ;
- le statut est Paid ;
- les dates de facture et de paiement sont ISO valides ;
- la facture est antérieure ou égale à la clôture ;
- le paiement est antérieur ou égal à la clôture ;
- le paiement n'est pas antérieur à la facture ;
- les lignes dupliquées ont une signature cohérente.

Durée :

```text
délai = diffDays(invoiceDate, datePaid)
```

### 7.3 Médiane NumPy-compatible

La médiane et les quantiles utilisent une interpolation linéaire.

```text
position = (n - 1) * p
lowerIndex = floor(position)
fraction = position - lowerIndex
value = lower + (upper - lower) * fraction
```

Pour P25/P75 avec niveau 0,5 :

```text
p25 = quantile(values, 0.25)
p50 = quantile(values, 0.50)
p75 = quantile(values, 0.75)
```

### 7.4 Routage

Ordre pour le calcul rapide :

1. modèle Cox si les conditions d'évolution sont remplies ;
2. médiane client si au moins cinq paiements ;
3. médiane catégorie si au moins cinq observations ;
4. médiane globale.

Paramètres confirmés :

- minimum client : 5 paiements ;
- minimum catégorie : 5 observations ;
- évolution client : au moins 3 paiements sur les 365 jours précédents ;
- seuil d'évolution : au moins 7 jours d'écart absolu avec la médiane globale du client ;
- intervalle : P25 à P75.

### 7.5 Exemple synthétique

Pour les valeurs `[10, 20, 30, 40]` :

```text
p25 = 17.5
p50 = 25
p75 = 32.5
```

Pour moins de cinq paiements sur un client sans catégorie suffisante, le calcul repli sur la médiane
globale. Cette règle n'est pas une validation d'un modèle statistique final.

## 8. Calcul PCA

### 8.1 Objectif

Calculer pour une ligne de prestation le nombre de jours, la part déjà constatée et la part restant
en produits constatés d'avance.

Source : `src/modules/cutoff/pca/calc.ts`.

### 8.2 Formules

```text
jours = diffDays(dateDébut, dateFin) + 1
```

Jours écoulés à la clôture :

```text
si clôture < dateDébut : écoulés = 0
si clôture >= dateFin : écoulés = jours
sinon : écoulés = diffDays(dateDébut, clôture) + 1
```

Montants :

```text
CA P/L = roundMoney(montantHT * écoulés / jours)
PCA bilan = montantHT - CA P/L
Prorata = écoulés / jours à 4 décimales
```

Une seule division produit le CA P/L ; le PCA est obtenu par différence pour garantir

```text
CA P/L + PCA bilan = montantHT
```

au centime près.

### 8.3 Exemple vérifié par test

Entrée issue de `pca.test.ts` :

```text
montant HT = 127200
date début = 2025-12-01
date fin = 2026-11-30
clôture = 2026-08-31
```

Résultat :

```text
jours = 365
écoulés = 274
prorata = 0.7507
CA P/L = 95487.12
PCA bilan = 31712.88
```

### 8.4 Cas particuliers

- date de fin avant date de début → valeurs nulles ;
- date de début postérieure à la clôture → écoulés 0 ;
- date de fin antérieure ou égale à la clôture → totalité du montant au P/L ;
- montant, date ou clôture invalide → valeurs calculées nulles ;
- les colonnes personnalisées sont conservées ;
- le recalcul est idempotent.

### 8.5 Tests associés

- `src/modules/cutoff/pca/pca.test.ts`
- `src/modules/cutoff/pca/`
- `src/modules/cutoff/entry.test.ts`

Les tests portés depuis `legacy/tests/test_cutoff_pca.py` sont décrits comme références.
Ils n'ont pas été exécutés dans cette sous-tâche.

## 9. Calcul FAE

### 9.1 Objectif

Calculer TVA et TTC d'une facture à établir, puis contrôler son éligibilité.

Sources :

- `src/modules/cutoff/fae/calc.ts`
- `src/modules/cutoff/fae/validation.ts`

### 9.2 Formules

```text
TVA = roundMoney(montantHT * taux)
TTC = montantHT + TVA
```

Un taux saisi peut être exprimé :

- comme ratio (`0.20`) ;
- en pourcentage (`20`) ;
- avec signe pourcentage (`20 %`).

Dans tous les cas, le taux doit être compris entre 0 et 1 après conversion.

### 9.3 Priorité du taux

1. taux saisi ;
2. taux du client dérivé de Fact_Revenue ;
3. taux absent → TVA et TTC restent nuls.

Pour un nouveau client, un taux explicite est requis.

### 9.4 Éligibilité

Une date de facturation anticipée postérieure à la clôture reste éligible :

```text
invoiceDate > closingDate => eligible
invoiceDate <= closingDate => exclue
```

Une date absente garde la ligne avec un avertissement.

### 9.5 Validations

Les validations FAE portent notamment sur :

- client obligatoire ;
- montant HT valide et positif ;
- compte de revenus autorisé ;
- taux saisi ou référentiel ;
- date de facturation anticipée ;
- dates début/fin ;
- cohérence entre période et clôture ;
- doublons.

Un taux saisi différent du référentiel est un avertissement dans l'application
courante, alors qu'il était bloquant dans l'ancienne application selon le commentaire
du code. Cette différence doit être validée avec le métier.

### 9.6 Tests associés

- `src/modules/cutoff/fae/fae.test.ts`
- `src/modules/cutoff/fae/accrual-powerbi.test.ts`
- `src/modules/cutoff/fae/neon-rows.test.ts`

## 10. Calcul AAE

### 10.1 Objectif

Calculer TVA et TTC d'un avoir à établir avec les mêmes règles d'arrondi que la FAE.

Source : `src/modules/cutoff/aae/calc.ts`.

### 10.2 Formules

```text
taux = taux saisi OU taux Fact_Revenue
TVA = roundMoney(montantHT * taux)
TTC = montantHT + TVA
```

Contrairement à la FAE, un nouveau client AAE doit fournir son taux : aucune TVA n'est inventée.

### 10.3 Cas particuliers

- taux illisible conservé dans la grille pour signaler l'erreur ;
- montant illisible ignoré dans les totaux ;
- TTC nul si HT ou taux absent ;
- contrôle `TTC = HT + TVA`.

### 10.4 Tests associés

- `src/modules/cutoff/aae/aae.test.ts`

## 11. Date attendue des factures en retard

### 11.1 Objectif

Calculer une date de règlement attendue à partir de l'échéance contractuelle.

Source : `src/modules/overdue/rules.ts`.

### 11.2 Formule

```text
dateAttendue = addDays(dueDate, days)
```

La règle locale par défaut est :

```text
days = 60
```

### 11.3 Limites

- `dueDate` doit être une date ISO valide ;
- `days` doit être un entier positif ou nul ;
- une date supérieure à `9999-12-31` est refusée ;
- un délai supérieur à 3 000 000 jours est refusé ;
- la date attendue ne peut pas être antérieure à la date de facture lors de la validation.

### 11.4 Tranche d'ancienneté

Source : `agingBucket()` :

| Jours | Tranche |
| --- | --- |
| ≤ 30 | 0–30 |
| 31–60 | 31–60 |
| 61–90 | 61–90 |
| 91–180 | 91–180 |
| > 180 | > 180 |

Les libellés d'affichage doivent être pris dans `src/i18n/messages/fr/overdue.json`,
mais la comparaison elle-même utilise les bornes ci-dessus.

### 11.5 Exemple

```text
dueDate = 2026-09-15
days = 60
dateAttendue = 2026-11-14
```

La validation de la date attendue écrit ensuite les lignes `overdue_payment_date`
dans une transaction.

## 12. Prédiction rapide du délai de règlement

### 12.1 Objectif

Produire une estimation locale du délai de paiement à partir des paiements historiques qualifiés.
La sortie est marquée `publicationAuthorized: false`.

Sources :

- `src/modules/payment-prediction/calculation.ts`
- `src/modules/payment-prediction/client-report.ts`
- `src/app/api/prediction/calculate/route.ts`

### 12.2 Prétraitement

1. valider la clôture ;
2. filtrer les factures Forecast postérieures à la clôture ;
3. regrouper les lignes historiques par source et numéro de facture ;
4. vérifier que les signatures paiement sont uniques ;
5. conserver uniquement les paiements observés avant la clôture ;
6. exclure les paiements antérieurs à la facture ;
7. calculer le délai en jours calendaires ;
8. classer les observations par client et catégorie.

Les montants et les dates futures de paiement ne sont pas utilisés comme prédicteurs.

### 12.3 Méthode Cox

Le calcul peut proposer Cox lorsque :

- le client a moins de cinq paiements ;
- au moins trois paiements récents sont disponibles dans les 365 jours ;
- l'écart absolu entre médiane récente et médiane historique du client atteint au moins sept jours.

La sortie Cox ne remplace pas les méthodes médianes sur tous les profils.

### 12.4 Routage final

```text
si COX admissible      -> COX
sinon si client >= 5   -> médiane client
sinon si catégorie >= 5 -> médiane catégorie
sinon                   -> médiane globale
```

La médiane est calculée en jours avec interpolation linéaire.

### 12.5 Intervalle

Pour chaque distribution :

```text
P25 = quantile(0.25)
P50 = quantile(0.50)
P75 = quantile(0.75)
```

Le niveau déclaré est `0.5`.

### 12.6 Cas particuliers

- aucune ligne Forecast postérieure → aucune prédiction ;
- aucun paiement historique qualifié → erreur ;
- catégorie absente → repli global ;
- moins de cinq observations client/catégorie → repli ;
- une date future par rapport à la clôture exclut l'observation ;
- paiement antérieur à la facture exclut l'observation ;
- aucune publication n'est autorisée.

### 12.7 Tests associés

- `src/modules/payment-prediction/calculation.test.ts`
- `src/modules/payment-prediction/calculation-route.test.ts`
- `src/modules/payment-prediction/client-report.test.ts`
- `src/modules/payment-prediction/cox-serving.test.ts`
- `src/modules/payment-prediction/database-source.test.ts`

Aucun test n'a été exécuté dans cette sous-tâche.

## 13. Hypothèses, seuils et limites

- EPS MRR : 0.005 ;
- arrondi : centime, demi loin de zéro ;
- médiane client : 5 paiements ;
- médiane catégorie : 5 paiements ;
- évolution récente : 3 paiements sur 365 jours ;
- seuil d'évolution Cox : 7 jours ;
- intervalle client : P25/P75 ;
- retard local : échéance + 60 jours ;
- limite locale des retards : 3 000 000 jours ;
- limite PCA : période bornée par la date de clôture ;
- aucun modèle survie final n'est démontré comme validé dans cette sous-tâche ;
- les notebooks Data Science restent expérimentaux tant que leur validation métier n'est pas réalisée.

## 14. Contrôles de complétude

| Attendu de la sous-tâche 4 | Résultat |
| --- | --- |
| Fonctions et classes de calcul identifiées | MRR, facturation, PCA, FAE, AAE, retards, prédiction |
| Entrées et sorties documentées | Champs et paramètres principaux décrits |
| Formules vérifiées dans l'implémentation | Montants, dates, PCA, TVA, médianes et routage |
| Prétraitements et valeurs manquantes | Dates invalides, montants invalides, doublons et absent de données |
| Hypothèses et seuils | Seuils MRR, délais, catégories et prédiction |
| Exemples reproductibles | Exemple PCA testé dans le dépôt et exemples synthétiques |
| Cas particuliers | Valeurs nulles, erreurs, filtres temporels et replis |
| Tests associés recensés | Fichiers Vitest cités sans résultat d'exécution |
| Limites et éléments non vérifiables | Interface, services externes et validation métier |

## 15. Sources principales

- `src/lib/core/money.ts`
- `src/lib/core/dates.ts`
- `src/modules/mrr/engine/codes.ts`
- `src/modules/mrr/engine/scenario.ts`
- `src/modules/billing/engine/forecast/generate.ts`
- `src/modules/billing/engine/forecast/engine.ts`
- `src/modules/billing/engine/reference/invoice-reference.ts`
- `src/modules/cutoff/pca/calc.ts`
- `src/modules/cutoff/fae/calc.ts`
- `src/modules/cutoff/fae/validation.ts`
- `src/modules/cutoff/aae/calc.ts`
- `src/modules/overdue/rules.ts`
- `src/modules/payment-prediction/calculation.ts`
- Tests Vitest associés dans les mêmes dossiers.

## Historique

| Date | Version | Description |
| --- | --- | --- |
| 2026-12-07 | 1.0 | Analyse des traitements et consolidation des formules vérifiées dans le code. |
