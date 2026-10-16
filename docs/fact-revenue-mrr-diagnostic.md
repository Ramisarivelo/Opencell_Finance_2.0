# Contrôle du MRR de Fact_Revenue : requêtes DAX de comparaison

L'application calcule le MRR **uniquement** avec la colonne `MRR` de `Fact_Revenue` : somme par `Long code` ×
`Period` × `Scenario` (× sous-catégorie pour le détail), sans répartir aucun montant. Le panneau
**Sources de données → Contrôle Fact_Revenue** affiche ce que l'application a stocké ; ces trois requêtes se
lancent dans Power BI (Vue de requête DAX, ou DAX Studio) pour comparer chiffre à chiffre.

La colonne `MRR` peut être du texte dans le modèle : `IFERROR(VALUE(...), 0)` reproduit la conversion de
l'application (texte → nombre, repli sur 0).

## 1. MRR par Source × Scénario × Période

À comparer au tableau « MRR par Source × Scénario × Period » du panneau (lignes et Σ MRR, 18 derniers mois et
6 suivants). Pour le réel, le panneau affiche les chiffres **avant dédoublonnage** (comme cette requête) ; la
ligne « Σ réel » les additionne tous scénarios confondus.

```dax
EVALUATE
SUMMARIZECOLUMNS(
  'Fact_Revenue'[Source],
  'Fact_Revenue'[Scenario],
  'Fact_Revenue'[Period],
  "Lignes", COUNTROWS('Fact_Revenue'),
  "MRR", SUMX('Fact_Revenue', IFERROR(VALUE('Fact_Revenue'[MRR]), 0))
)
ORDER BY 'Fact_Revenue'[Period], 'Fact_Revenue'[Source], 'Fact_Revenue'[Scenario]
```

Lecture :

* si les lignes réelles sont **dupliquées par scénario** (même Σ MRR dans plusieurs scénarios pour une même
  `Period`), l'application ne compte qu'**une fois** chaque ligne réelle ; le total attendu du réel est donc la
  Σ d'**un seul** scénario (et non la somme des scénarios) ;
* pour les mois **postérieurs à la clôture**, seules les lignes de prévision comptent ; les lignes réelles dont la
  `Period` dépasse la clôture ne servent jamais de réel ;
* si plusieurs `Source` / `TransType` de prévision ont un MRR pour le même code et le même mois, leur somme peut
  doubler le MRR : choisir les sources retenues dans le panneau (« Sources de prévision retenues pour le MRR »).

## 2. Détail d'un Long code

Remplacer `OVH` par le début ou un fragment du Long code. À comparer à la recherche par code du panneau (MRR
par sous-catégorie et par mois, avec le mouvement détecté).

```dax
DEFINE
  VAR _code = "OVH"
EVALUATE
CALCULATETABLE(
  SUMMARIZECOLUMNS(
    'Fact_Revenue'[Long code],
    'Fact_Revenue'[Source],
    'Fact_Revenue'[Scenario],
    'Fact_Revenue'[Revenue sub-category],
    'Fact_Revenue'[Period],
    "Lignes", COUNTROWS('Fact_Revenue'),
    "MRR", SUMX('Fact_Revenue', IFERROR(VALUE('Fact_Revenue'[MRR]), 0))
  ),
  FILTER(ALL('Fact_Revenue'[Long code]), SEARCH(_code, 'Fact_Revenue'[Long code], 1, 0) > 0)
)
ORDER BY 'Fact_Revenue'[Long code], 'Fact_Revenue'[Period], 'Fact_Revenue'[Scenario]
```

Un code qui s'arrête en juillet doit avoir un MRR nul à partir de la `Period` de juillet : le Churn est alors
en juillet (le MRR de juillet est 0 alors que celui de juin est positif), jamais en août.

## 3. Valeurs distinctes, MRR vides et doublons

```dax
// a) Source × TransType × Scenario, avec MRR vide ou illisible
EVALUATE
SUMMARIZECOLUMNS(
  'Fact_Revenue'[Source],
  'Fact_Revenue'[TransType],
  'Fact_Revenue'[Scenario],
  "Lignes", COUNTROWS('Fact_Revenue'),
  "MRR vide", COUNTROWS(FILTER('Fact_Revenue', ISERROR(VALUE('Fact_Revenue'[MRR])) || ISBLANK('Fact_Revenue'[MRR]))),
  "MRR", SUMX('Fact_Revenue', IFERROR(VALUE('Fact_Revenue'[MRR]), 0))
)
ORDER BY [Lignes] DESC
```

```dax
// b) Lignes de facture présentes plusieurs fois pour la même Period (doublons éventuels)
EVALUATE
TOPN(
  20,
  FILTER(
    SUMMARIZECOLUMNS(
      'Fact_Revenue'[Invoice ID],
      'Fact_Revenue'[Invoice Line ID],
      'Fact_Revenue'[Period],
      "n", COUNTROWS('Fact_Revenue')
    ),
    [n] > 1
  ),
  [n], DESC
)
```

La requête b) peut légitimement renvoyer des lignes (une ligne répétée par scénario). Comparer avec les
indicateurs « Doublons (ligne, Period) » (conflits restants après extraction) et « Doublons écartés » (copies
identiques repliées, par exemple par scénario) du panneau.

## Hypothèses du module (à confirmer avec ces requêtes)

1. Une ligne de `Fact_Revenue` par ligne de facture **et par `Period`** ; `MRR` est le MRR **mensuel** de la
   ligne pour cette `Period`.
2. Le réel (`Source` = Pennylane ou Legacy) donne les mois ≤ clôture ; la prévision (autres `Source`) donne les
   mois > clôture, par `Scenario`. Les lignes réelles des mois > clôture ne sont jamais utilisées.
3. Toutes les `Source` de prévision sont des lignes de MRR et sont additionnées, sauf restriction choisie dans
   le panneau. Un recouvrement entre sources est signalé à la création.
4. La prévision Power BI porte **tout** le MRR attendu de chaque scénario : un code absent d'un mois de
   prévision qui contient d'autres lignes vaut 0 (c'est ainsi qu'un arrêt apparaît au mois exact). Un mois sans
   aucune ligne de prévision est prolongé à plat depuis le mois précédent (signalé).
