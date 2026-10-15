# MRR « à partir de Power BI » : réels et prévisions depuis `Fact_Revenue`

L'application n'utilise qu'**une seule table Power BI : `Fact_Revenue`**. Elle est lue deux fois, dans deux
instantanés séparés en base (additif, aucune table existante modifiée) :

| Instantané | Lignes lues | Table | Consommateurs |
|---|---|---|---|
| Réel | `Source` = Pennylane ou Legacy (insensible à la casse) | `fact_revenue_snapshot` / `fact_revenue_line` | MRR (mois réels), facturation, FAE, retards |
| Prévision | `Source` **différente** de Pennylane / Legacy | `fact_forecast_snapshot` / `fact_forecast_line` | MRR « à partir de Power BI » uniquement |

Les consommateurs existants ne voient donc jamais de ligne prévisionnelle.

## Colonnes de `Fact_Revenue` utilisées

Noms comparés sans casse ni ponctuation (`Long code`, `long_code`, `LONG CODE` sont équivalents). Colonnes
obligatoires pour la prévision : `Source`, `Scenario`, `Long code`. Toutes les autres sont facultatives : si elles
sont absentes du modèle, l'extraction continue et signale l'absence.

| Colonne | Usage |
|---|---|
| `Source` | sépare réel (Pennylane / Legacy) et prévision (le reste) |
| `TransType` | découverte seulement (affichée), jamais utilisée comme filtre |
| `Scenario` | scénario du MRR (voir plus bas) |
| `Long code`, `Short code` | code projet (Long code, à défaut Short code) |
| `End customer`, `Billable customer` | client (End customer, à défaut Billable customer) |
| `Revenue category`, `Revenue sub-category` | classement Licensing / Professional Services ; sous-catégorie = produit |
| `Project`, `Deal status`, `Sales status` | nom du projet, informations |
| `Period` | mois de la ligne ; texte ou date acceptés (voir formats) |
| `MRR` | MRR du mois si la colonne existe ; **texte** converti comme DAX `VALUE`, valeur illisible = absente |
| `Base Amount Ex VAT` | montant HT quand `MRR` est absent |
| `Period start date`, `Period end date` | période de service pour étaler un montant |
| `Invoice date` | informatif |

Formats de `Period` acceptés : date ISO (avec ou sans heure), `AAAA-MM`, `AAAAMM`, `AAAAMMJJ`, jour sériel Excel,
`mm/aaaa`, `jj/mm/aaaa`, `mmm-aa` en français ou en anglais (« janv.-26 », « Sept-26 », « Dec 2026 »). Une période
illisible est comptée et signalée ; la ligne n'est alors utilisable que par sa période de service.

## Règle de calcul des mois de prévision

1. **Classement et identité** comme pour les réels : catégorie Licensing / récurrente → ligne MRR, Services /
   Professional Services → ligne PS, le reste est ignoré. Identité = client × code projet × produit.
2. **Montant et mois d'une ligne**, par ordre de priorité :
   1. colonne `MRR` non nulle et `Period` lisible : ce MRR au mois de `Period` ;
   2. sinon `Base Amount Ex VAT` avec `Period start date` → `Period end date` : montant étalé sur les mois de la
      période de service, prorata de jours (comme une facture réelle) ;
   3. sinon `Base Amount Ex VAT` au mois de `Period` ;
   4. sinon la ligne est ignorée (comptée dans le rapport).
3. Seuls les mois **postérieurs à la clôture** et dans l'horizon sont repris ; les montants d'un même scénario,
   code, client, produit et mois s'additionnent.
4. **Scénarios** : la valeur de `Scenario` passe par la table d'alias de la Base de facturation (« Base case » et
   « Board case » → BC, « Sales case » / « Sales - Funnel » → SF, « Worst case » → WC…). Une valeur inconnue devient
   un scénario libre : code dérivé du libellé, libellé d'origine conservé ; une valeur vide devient « Sans scénario ».
5. **Assemblage** : pour chaque scénario du modèle, les lignes réelles (Fact_Revenue réel) sont prolongées à plat
   depuis la clôture, puis les mois présents dans le modèle (même client, code et produit) les remplacent ; les
   identités présentes seulement dans le modèle sont ajoutées. Les mois réels (≤ clôture) restent verrouillés ; les
   mois de prévision sont modifiables. Sans prévision extraite, repli sur BC et SF prolongés à plat.
6. Les mouvements (New, Reactivation, Upsell, Downsell, Churn) sont ensuite **dérivés** par la règle DAX au niveau
   code projet × scénario (voir `docs/mrr-mouvements.md`).

## Extraction et limites Power BI

« Actualiser les prévisions Power BI » (boîte « Nouveau MRR » → « À partir de Power BI ») appelle
`POST /api/mrr/forecast` :

1. lit une ligne de `Fact_Revenue` pour repérer les colonnes réellement présentes ;
2. **découverte** : valeurs distinctes de `Source` / `TransType` / `Scenario` avec effectifs sur toute la table,
   affichées dans la boîte de création pour vérifier les vraies valeurs du modèle ;
3. une requête par scénario ; si Power BI approche ses limites (100 000 lignes / 1 000 000 de valeurs), le
   périmètre est découpé par préfixe de `Long code` (récursivement). En cas d'erreur ou d'absence d'accès, la
   création continue avec les mois réels seuls et un message explicite.

## Vérifier avec le modèle réel (aucun accès Power BI n'a été disponible pour le développement)

Dans DAX Query View (ou DAX Studio), exécuter :

```dax
// 1. Colonnes de Fact_Revenue et leur type
EVALUATE
SELECTCOLUMNS(
  FILTER(INFO.VIEW.COLUMNS(), [Table] = "Fact_Revenue"),
  "Colonne", [Name], "Type", [DataType]
)

// 2. Valeurs de Source / TransType / Scenario et effectifs
EVALUATE
SUMMARIZECOLUMNS(
  'Fact_Revenue'[Source], 'Fact_Revenue'[TransType], 'Fact_Revenue'[Scenario],
  "Lignes", COUNTROWS('Fact_Revenue')
)
ORDER BY [Lignes] DESC
```

Points à confirmer : (a) la colonne `MRR` existe-t-elle dans `Fact_Revenue` (sinon la règle 2.1 est sans objet) ;
(b) les valeurs de `Source` autres que Pennylane / Legacy sont bien des prévisions ; (c) les valeurs de `Scenario`
et leur correspondance avec BC / SF ; (d) le format de `Period`.
