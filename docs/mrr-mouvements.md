# MRR : règle des mouvements (DAX, code projet × scénario)

Source unique des mouvements du module MRR (`src/modules/mrr/engine/codes.ts`) : tableau de bord, pont, histogramme,
éditeur de mouvements, contrôles, export et transfert vers la Base de facturation.

## Table de référence

Pour chaque version : **mois × code projet (Long code) × scénario → MRR**, somme de toutes les lignes (clients,
produits) du code. Les lignes (client × code × produit, MRR mensuel) restent la donnée éditable ; la table par code et
les mouvements en sont **dérivés** (rien d'autre n'est stocké).

## Source du MRR (Fact_Revenue)

Le MRR mensuel par code, mois, scénario (et sous-catégorie pour le détail) est la **somme de la colonne `MRR` de
`Fact_Revenue`** pour la `Period` du mois (texte converti comme DAX `VALUE`, repli sur 0) : aucune répartition
de montant sur des périodes de service, aucune dérivation depuis `Base Amount Ex VAT`. Mois ≤ clôture : lignes
réelles (Pennylane / Legacy) comptées une fois ; mois > clôture : lignes de prévision par scénario. Détail,
hypothèses et contrôles dans [mrr-fact-revenue-forecast.md](mrr-fact-revenue-forecast.md) ; requêtes de
comparaison dans [fact-revenue-mrr-diagnostic.md](fact-revenue-mrr-diagnostic.md). Conséquence : un code qui
s'arrête en juillet (MRR de juillet = 0) churne en juillet, au mois exact où la colonne `MRR` s'arrête.

Les **Professional Services** (hors MRR, aucun mouvement) suivent la même logique avec la colonne
**`Revenue MTD`** : revenu mensuel de la `Period`, sommé par scénario × client × code projet × sous-catégorie ×
`Period` pour les lignes de catégorie `Services` / `Professional Services`, toutes sources confondues. Jamais
`Base Amount Ex VAT` (montant du contrat, répété sur chaque `Period`). Voir
[mrr-fact-revenue-forecast.md](mrr-fact-revenue-forecast.md#professional-services--la-colonne-revenue-mtd).

## Règle

Pour chaque ligne (code, mois, scénario), `MRR` = MRR du code, `PrevMRR` = MRR du même code et scénario le mois
précédent (0 sinon), `_delta = MRR − PrevMRR`, `_firstPeriod` = premier mois à MRR > 0 pour ce code et ce scénario,
`_isNewYear` = année du mois = année de `_firstPeriod` :

```
SWITCH(TRUE(),
  _isNewYear && MRR > 0,                    "New",
  MRR = 0 && PrevMRR > 0,                   "Churn",
  MRR > 0 && PrevMRR = 0 && NOT _isNewYear, "Reactivation",
  _delta > 0 && PrevMRR > 0,                "Upsell",
  _delta < 0 && MRR > 0,                    "Downsell",
  _delta = 0 && PrevMRR > 0,                "Carry-over",
  MRR = 0 && PrevMRR = 0,                   "No MRR",
  "Downsell")
```

La règle s'applique à chaque scénario indépendamment.

## Montants (décisions)

* Montant d'un mouvement = `_delta` pour New, Reactivation, Upsell, Downsell et Churn. Carry-over et No MRR ne sont
  pas des mouvements.
* **Année de création** : toute variation, à la hausse comme à la baisse, d'un code dans l'année civile de sa première
  activité est un **New** (signé). Exemple : code créé en mars à 100, porté à 150 en juin, ramené à 120 en octobre →
  New +100 (mars), New +50 (juin), New −30 (octobre) ; dès l'année suivante, Upsell / Downsell.
* Arrêt puis reprise la même année : Churn puis New ; l'année suivante : Churn puis Reactivation.
* **Identité du pont**, exacte chaque mois : Ouverture (ΣPrevMRR) + New + Reactivation + Upsell + Downsell + Churn =
  Clôture (ΣMRR).
* **Histogramme** : Report + New + Reactivation + Upsell = MRR de clôture, où Report = clôture − (New + Reactivation +
  Upsell) = ouverture + Downsell + Churn ; Downsell et Churn sont aussi tracés sous l'axe. Décomposition annuelle :
  ouverture d'exercice + cumul des mouvements signés depuis janvier = MRR du mois.
* **Mois d'ouverture** de l'horizon : pas de mouvement ; un code actif à l'ouverture est réputé créé avant l'horizon
  (jamais New). L'historique antérieur à l'horizon est inconnu : un code inactif à l'ouverture, actif avant, est classé
  New (et non Reactivation) à sa reprise.

## Détail par sous-catégorie

Le calcul de la catégorie vient uniquement de l'agrégat du code ; le détail par produit est conservé. Chaque produit du
code affiche son propre écart signé (`MRR_produit − PrevMRR_produit`) ; la somme égale l'écart du code, donc le pont
reste exact. Avec des signes mixtes dans un même code et un même mois (un produit monte, un autre baisse), la
catégorie est celle du code et chaque ligne montre son écart signé. Un produit qui disparaît alors que le code reste
actif apparaît comme son écart négatif sous la catégorie du code.

## Édition

Ajouter / modifier / supprimer un mouvement modifie le MRR de la ligne choisie (ajout, modification) ou de toutes les
lignes du code qui bougent ce mois-là (suppression), sur la durée choisie. L'aperçu montre l'effet dérivé par la règle
DAX et avertit des reclassements (« sera classé New car le code est nouveau en 2026 »).

## Transfert vers la Base de facturation et export

Disposition Opening / Churn / Downsell / Upsell / New / Closing, lecteurs inchangés : les mouvements écrits sont ceux
de la règle DAX, **Reactivation repliée dans New**. Chaque ligne reste équilibrée (Opening + rôles = Closing) : l'écart
d'une ligne suit la catégorie de son code ; les écarts de signe contraire au rôle (New ou Upsell négatif, Churn ou
Downsell positif) et les écarts qui se compensent entre produits d'un même code sont rangés en Downsell / Upsell car
les lecteurs refusent des New / Upsell négatifs. Export puis réimport redonne les mêmes mouvements : à l'import, le MRR
de clôture par ligne est la seule donnée lue, les blocs de mouvements du fichier ne servent qu'au rapprochement.

## Rapprochement à l'import

Par scénario et mois, les blocs New / Upsell / Downsell / Churn / Closing du classeur sont comparés aux mouvements
dérivés. Le MRR de clôture doit correspondre au centime. Les écarts de mouvements sont expliqués par catégorie : année de
création, reprise (Reactivation), nouveau produit sur un code actif, fin d'un produit sur un code actif, compensation
entre produits, même montant net avec un autre rôle, autre. La règle DAX fait autorité.
