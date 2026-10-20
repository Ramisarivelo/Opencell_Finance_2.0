# MRR « à partir de Power BI » : réels et prévisions depuis `Fact_Revenue`

L'application n'utilise qu'**une seule table Power BI : `Fact_Revenue`**. Elle est lue deux fois, dans deux
instantanés séparés en base :

| Instantané | Lignes lues | Table | Consommateurs |
|---|---|---|---|
| Réel | `Source` = Pennylane ou Legacy (insensible à la casse), **toutes les `Period`** | `fact_revenue_snapshot` / `fact_revenue_line` | MRR (mois réels), facturation, FAE, retards |
| Prévision | `Source` **différente** de Pennylane / Legacy | `fact_forecast_snapshot` / `fact_forecast_line` | MRR « à partir de Power BI » uniquement |

Les consommateurs existants ne voient jamais de ligne prévisionnelle.

## Règle unique du MRR : la colonne `MRR`, par `Period`

`Fact_Revenue` contient **une ligne par ligne de facture et par `Period`** : une ligne couvrant plusieurs mois
est répétée pour chaque `Period`, avec dans la colonne **`MRR`** le MRR **mensuel** de ce mois. Donc :

```
MRR(Long code, Period, Scenario [, Revenue sub-category]) = Σ MRR des lignes correspondantes de Fact_Revenue
```

* `MRR` est du texte dans le modèle : conversion comme DAX `VALUE`, valeur vide ou illisible = 0 (comptée et
  signalée) ; `1 234,50`, `1.234,50`, `(10,00)` sont acceptés.
* **Aucune répartition, aucune dérivation depuis `Base Amount Ex VAT`.** Un Licensing sans `MRR` est ignoré.
* `PrevMRR` = MRR du mois précédent pour le même code et le même scénario ; les mouvements sont classés par la
  règle DAX au niveau code projet (voir [mrr-mouvements.md](mrr-mouvements.md)).

### Quelles lignes pour quel mois

| Mois | Lignes utilisées |
|---|---|
| ≤ mois de clôture (réel) | lignes **réelles** (Pennylane / Legacy) dont `Period` = ce mois. Chaque ligne réelle est comptée **une fois**, même si le modèle la duplique par scénario |
| > mois de clôture (prévision) | lignes **de prévision** (autres `Source`) dont `Period` = ce mois, **par scénario** |
| > clôture, lignes réelles | **jamais** utilisées comme réel (par exemple une facture annuelle déjà émise pour des mois futurs) |
| ≤ clôture, lignes de prévision | jamais utilisées |

Hypothèses documentées (à confirmer avec [fact-revenue-mrr-diagnostic.md](fact-revenue-mrr-diagnostic.md)) :

1. **Réel + prévision d'un même mois ne se cumulent jamais** : la clôture sépare les deux.
2. **Plusieurs Source / TransType de prévision** : toutes les sources non réelles sont additionnées, car le
   modèle réel n'a pas pu être consulté. Si plusieurs Source / TransType alimentent la même cellule (scénario ×
   code × mois), la création signale le recouvrement (risque de double compte) et le panneau « Contrôle
   Fact_Revenue » permet de choisir les sources retenues (réglage stocké en base, `mrr.forecastSources`).
3. **La prévision porte tout le MRR du scénario.** Pour un mois qui a au moins une ligne de prévision dans un
   scénario, le MRR de chaque identité est lu uniquement dans ces lignes : une identité absente vaut 0 (c'est
   ainsi qu'un code qui s'arrête dans la prévision churne au mois exact). Un mois sans **aucune** ligne de
   prévision dans le scénario est prolongé à plat depuis le mois précédent, et signalé (`flatMonths`). Sans
   aucune prévision extraite : repli sur BC et SF prolongés à plat.
4. Le classement Licensing / PS ne filtre pas le MRR : toute ligne à `MRR` non nul compte, comme la somme DAX.
   Les **PS** (hors MRR) viennent de la colonne `Revenue MTD` (section suivante), plus jamais du montant HT.

## Professional Services : la colonne `Revenue MTD`

Comme `MRR` pour le Licensing, `Revenue MTD` est le revenu **mensuel** de la ligne pour sa `Period` (texte
converti comme DAX `VALUE`, repli sur 0 ; `1 234,50` et `(10,00)` acceptés). Un contrat de 100 000 répété sur
12 `Period` avec `Revenue MTD` = 1 000 donne 1 000 de PS par mois, pas 100 000.

```
PS(scénario, client, Long code, sous-catégorie, Period) = Σ Revenue MTD des lignes classées PS
```

* **Lignes classées PS** : `Revenue category` = `Services` ou `Professional Services` (ou « non récurrent »). Les
  catégories `Facilities recharge`, `Other` (loyer…), `T&E recharge`, etc. sont exclues ; `License` garde la
  colonne `MRR` (inchangé).
* **Toutes sources ensemble** : Pennylane, Legacy, accruals, prévision. Mois ≤ clôture : lignes réelles seules
  (comme le MRR). Mois > clôture : `Revenue MTD` des lignes réelles déjà présentes pour ce mois + lignes de
  prévision, par scénario (les lignes réelles sont des copies indépendantes du scénario).
* Un avoir (`Revenue MTD` négatif) est conservé tel quel ; une ligne à `Revenue MTD` nul ne produit rien.
* Les lignes PS gardent le format du modèle MRR (mois, montant HT, client, code projet, produit = sous-catégorie,
  scénario).
* **Instantané ancien** (sans `Revenue MTD`, indicateur `hasRevenueMtdColumn`) : la création depuis Power BI est
  refusée (« actualisez Fact_Revenue » / « actualisez les prévisions Power BI ») ; l'import d'un classeur garde
  ses PS réels et avertit. Aucun repli sur `Base Amount Ex VAT`.
* Contrôle : le panneau « Contrôle Fact_Revenue » affiche les PS par année et par scénario tels que l'application
  les calcule, et la Σ brute de `Revenue MTD` par origine × Source × `Revenue category` ; un avis est émis si les
  PS d'une année pleine dépassent 3 fois ceux de l'année précédente. Exemple mesuré (BC, 2027) : Σ `Revenue MTD`
  de `Services` = 368 437 (sous-catégorie `Fixed Fee Integration Services`, Source Forecast) contre
  4 421 244 de `Base Amount Ex VAT` pour les mêmes lignes.

## Colonnes de `Fact_Revenue` utilisées

Noms comparés sans casse ni ponctuation (`Long code`, `long_code`, `LONG CODE` sont équivalents). Obligatoires :
`Source`, `Long code` (et `Scenario` pour la prévision). `MRR` et `Period` sont indispensables au MRR : sans
`MRR`, l'extraction avertit et aucun MRR n'est calculé ; sans `Period` aucune ligne n'a de mois.

| Colonne | Usage |
|---|---|
| `Source` | sépare réel (Pennylane / Legacy) et prévision (le reste) |
| `TransType` | informatif (affiché dans le contrôle), jamais un filtre |
| `Scenario` | scénario de la prévision ; sans effet sur le réel (dédoublonné) |
| `Long code`, `Short code` | code projet (Long code, à défaut Short code) |
| `End customer`, `Billable customer` | client |
| `Revenue category`, `Revenue sub-category` | classement ; sous-catégorie = produit |
| `Period` | mois de la ligne ; texte, nombre ou date |
| `MRR` | MRR mensuel du mois de `Period` |
| `Revenue MTD` | revenu mensuel du mois de `Period` : **source des PS** (catégorie Services) |
| `Base Amount Ex VAT`, `Period start date`, `Period end date` | facturation, FAE ; périodicité informative (jamais les PS) |
| `Invoice ID`, `Invoice Line ID` et les autres colonnes de facture | facturation, FAE, retards, dédoublonnage |

Formats de `Period` acceptés : date ISO (avec ou sans heure), `AAAA-MM`, `AAAAMM`, `AAAAMMJJ`, jour sériel Excel,
`mm/aaaa`, `jj/mm/aaaa`, `mmm-aa` en français ou en anglais (« janv.-26 », « Sept-26 », « Dec 2026 »). Une
période illisible est comptée et signalée ; la ligne n'entre alors dans aucun mois.

## Extraction et limites Power BI

**Réel** (`POST /api/fact-revenue`, bouton « Actualiser les factures », flux de progression) :

1. sonde les colonnes présentes ; liste les `Period` distinctes ;
2. **filtre sur `Period`, jamais sur la date de facture** : une facture datée de l'année N dont les périodes
   tombent en N+1 est complète ; les lignes sans date de facture ne disparaissent plus ;
3. une requête par groupe de `Period` (une année), trois en parallèle ; si Power BI approche ses limites
   (100 000 lignes / 1 000 000 de valeurs) le groupe est redécoupé par préfixe de `Long code` ; `maxDuration`
   300 s, progression affichée dans le bouton ;
4. **dédoublonnage** d'une ligne réelle : même facture, ligne, période, code, sous-catégorie, client, MRR et
   montant, quel que soit le `Scenario` (le modèle peut dupliquer le réel par scénario). Deux périodes d'une même
   ligne ne sont jamais des doublons ;
5. stockage : une ligne par facture × ligne × période, avec `periodMonth` et `mrr` ; les statistiques brutes
   (avant dédoublonnage, par Source × Scenario × mois) sont conservées pour la comparaison avec Power BI ;
6. à la lecture, les modules facturation, FAE et retards reçoivent la vue d'avant (une ligne par facture,
   scénario « Base case » seul s'il existe) : leur comportement est inchangé.

**Prévision** (`POST /api/mrr/forecast`, « Actualiser les prévisions Power BI ») : sonde, découverte des valeurs
distinctes de `Source` / `TransType` / `Scenario` avec effectifs, une requête par scénario, découpage par
préfixe de `Long code` au besoin. En cas d'erreur ou d'absence d'accès, la création continue avec les mois
réels seuls et un message explicite.

Un instantané (réel ou prévision) **antérieur à l'ajout de `Revenue MTD`** refuse la création (voir PS ci-dessus).
Un instantané réel **antérieur à ce changement** n'a pas de `MRR` : la création et l'alignement refusent de
dériver quoi que ce soit des montants et demandent d'actualiser Fact_Revenue.

## Alignement d'un classeur importé

Après import, les mois ≤ clôture de chaque ligne du classeur prennent le MRR de Fact_Revenue (colonne MRR par
`Period`), rapprochement de client + code + produit sans casse, accents, espaces ni ponctuation (à défaut code +
produit, ou code seul, s'ils sont uniques des deux côtés). La prévision du classeur (mois > clôture) est
conservée. Le rapport d'alignement liste :

* les **lignes du classeur sans MRR réel** dans Fact_Revenue : leurs mois réels sont mis à 0, avec leur montant
  (Σ réel retiré et MRR de clôture retiré) ;
* les **écarts de clôture par code** (MRR classeur − MRR Fact_Revenue à la clôture) : un tel écart crée un
  mouvement le mois suivant la clôture, car la prévision du classeur n'est pas modifiée ;
* le MRR total par mois réel, classeur contre Fact_Revenue ;
* les lignes Fact_Revenue absentes du classeur (ajoutées, prolongées à plat).

## Contrôles automatiques (jamais bloquants)

À la création, à l'import, à l'actualisation des mois réels et après l'actualisation de Fact_Revenue : variation
du MRR total d'un mois au suivant au-delà de ±20 %, Upsell ou New d'un code supérieur à 3 fois son MRR
précédent, nouveau code supérieur à 25 % du MRR total précédent, MRR total supérieur à 3 fois le maximum de
référence (classeur, brouillon précédent ou mois réels). Les avis sont affichés (rouge pour le dépassement de
référence), journalisés avec la version et ajoutés au rapport.

## Page Sources de données

La page n'affiche plus que l'état des connexions (Microsoft Entra ID, Power BI, Pennylane, Neon), le bouton
« Actualiser les factures » et deux exports Excel. Le panneau de contrôle Fact_Revenue (agrégats, recherche
d'un Long code, export CSV `/api/mrr/diagnostic`, choix des sources de prévision) a été supprimé ; les requêtes DAX
de comparaison restent dans [fact-revenue-mrr-diagnostic.md](fact-revenue-mrr-diagnostic.md).

**Exports Excel** (`POST /api/powerbi/export`) : `Fact_Revenue` et `Fact_Revenue_Monthly` sont lues en direct
dans le modèle Power BI (toutes colonnes, toutes lignes, liste blanche de tables). Une table qui dépasse les limites
d'Execute Queries est découpée par préfixe de Long code (sinon de la première colonne texte), partition par
partition, sous le pilotage du navigateur ; le classeur .xlsx est généré dans le navigateur.
