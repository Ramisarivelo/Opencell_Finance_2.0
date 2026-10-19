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

## Décalage d'un mouvement dans le temps

Dans l'éditeur, « Modifier » permet de changer le **mois** d'un mouvement (liste déroulante ou boutons mois précédent /
suivant), sur les seuls mois de prévision (> clôture, dans l'horizon). Le mouvement est celui du **code projet** (écart
de MRR dérivé par la règle DAX) ; le déplacer de A vers B est **une seule écriture atomique** (une entrée de journal
« Décalage de l'Upsell de mars à avril 2026 », annulable par le toast « Annuler », visible dans l'historique des deux mois).

Règle de niveau : pour chaque ligne du code qui bouge au mois A (écart `MRR(A) − MRR(A−1)` non nul), le MRR de la ligne
change **uniquement entre A et B**, le niveau final est inchangé.

* B après A : de A à B−1, le niveau revient au niveau précédent (`−écart`) ; à partir de B, le niveau du mouvement
  s'applique (comme avant) : mars +1 000 → avril : mars revient, avril porte +1 000, tous les mois suivants gardent le
  même niveau final.
* B avant A : de B à A−1, le niveau du mouvement s'applique (`+écart`).

Conséquences, toutes calculées par la règle DAX (jamais devinées) et signalées dans l'aperçu :

* **Collision** : si le code a déjà un mouvement en B, les deux sont combinés (somme des écarts) ; l'aperçu l'indique
  (« avril comporte déjà un mouvement … : les deux sont combinés (+800) ») et classe le résultat.
* **Année de création** : si le déplacement change le premier mois d'activité du code (New décalé), l'aperçu affiche
  l'ancien et le nouveau premier mois ; si l'année change (New de décembre décalé en janvier), les variations de la
  nouvelle année de création deviennent des New et les anciennes sont reclassées (« Classification recalculée … Upsell → New »).
* **Bornes** : mois d'arrivée réel (≤ clôture), hors horizon ou identique : refus. Un décalage qui rendrait un niveau
  négatif (mouvement contraire entre les deux mois) n'est pas refusé : l'aperçu avertit (« avoir ? »), voir plus bas.
* L'aperçu du pont montre **les deux mois** (départ et arrivée) : mouvements et clôture, avant / après.
* Le montant n'est pas modifiable en même temps que le mois : enregistrer d'abord le décalage.

## Budget d'une année future (extension de l'horizon)

Sur un brouillon, « Ajouter l'année N+1 » (ou un saut de plusieurs années : les années intermédiaires sont créées)
prolonge l'horizon jusqu'à décembre de l'année cible (`src/modules/mrr/engine/horizon.ts`).

* **Report à plat par défaut** : chaque mois des années ajoutées reprend le MRR du dernier mois de l'horizon d'origine
  (décembre de l'année précédente), pour **chaque scénario et chaque ligne** ; une ligne à 0 en décembre reste à 0. Aucun
  mouvement n'est créé par le report (le pont des mois ajoutés n'a que du report). Un horizon qui ne finit pas en
  décembre est d'abord complété avec le même niveau.
* **Professional Services : non reportés** (non récurrents) ; l'année ajoutée n'en contient aucun.
* Tous les nouveaux mois sont de la **prévision**, modifiables (mouvements, niveau, PS).
* Durée maximale : dix ans d'écart entre ouverture et fin, comme à la création. L'horizon n'est jamais raccourci par
  les autres flux (changement de clôture, actualisation des réels, copie) ; il peut être prolongé par la clôture.
* **Retrait** de la dernière année : seulement si elle est intacte (chaque mois de chaque ligne = report de décembre
  précédent, aucun PS) et si elle dépasse l'horizon de base de la clôture ; sinon refus avec l'explication (ligne
  modifiée, PS présents, horizon de base).
* Journal : « Ajout de l'année 2028 (report de décembre 2027) », « Suppression de l'année 2028 … ». Les versions
  validées sont en lecture seule : créer d'abord la version suivante.
* Export Excel et transfert vers la Base de facturation : colonnes mensuelles et blocs FY (FY27 P, FY28 P…) générés
  pour toute la durée de l'horizon ; l'aller-retour export → import conserve l'horizon et les valeurs.

## MRR négatif (avoirs)

Un MRR négatif (avoir dans Fact_Revenue, clôture négative dans un classeur) est **un avertissement, jamais un blocage**,
sur les mois réels comme prévisionnels : validation, édition (mouvement, niveau), décalage, ajout d'année, import,
création depuis Fact_Revenue et transfert vers la Base de facturation ne le refusent plus. Les règles de signe par type de
mouvement (New / Upsell positifs, Downsell / Churn négatifs) sont indépendantes et inchangées.

* **Contrôle** `NEGATIVE_MRR` (non bloquant) : liste chaque cellule négative (scénario, client, code et nom du projet,
  produit, mois, montant) **non confirmée**. Onglet « Historique et contrôles » : question « S'agit-il d'un avoir ? »,
  bouton Confirmer par ligne et « Tout confirmer » pour les lignes filtrées, note facultative.
* **Confirmation** : table `mrr_negative_ack` (version, code scénario, client, code projet, produit, mois, montant
  confirmé, note, qui, quand). Elle est liée à l'identité de la ligne et au **montant** : si le montant change, elle est
  caduque et l'avertissement revient (l'annulation d'une édition la rétablit). Retrait possible tant que la version est un
  brouillon ; une version validée garde ses confirmations en lecture seule. Chaque confirmation ou retrait est journalisé
  (qui, quand, ligne, mois, montant, note).
* **Nouvelle version** : les confirmations dont le montant est inchangé sont reportées dans la nouvelle version (une entrée
  de journal l'indique) ; les autres ne le sont pas. Renommer un scénario ou changer l'identité d'une ligne déplace ses
  confirmations.
* **Aperçus** (éditeur, décalage, ajout d'année) : note « cela donnera un MRR négatif en {mois} — avoir ? » au lieu d'un refus.
* **En-tête de version** : pastille « N négatifs non confirmés » (ouvre l'onglet des contrôles) ; la validation reste
  possible et rappelle le nombre de négatifs non confirmés.
* **Base de facturation** : les valeurs négatives circulent avec leur signe métier dans `BillingSource`
  (`MrrSourceRecord.negativeMrr?: { confirmed }` sur les enregistrements d'une ligne × mois à clôture négative,
  `metadata.negativeMrr?: { total, unconfirmed }`). La règle de blocage de la facturation est appliquée côté facturation.

### Effet des négatifs sur les mouvements (règle DAX inchangée)

La classification DAX ci-dessus s'applique telle quelle : un MRR de code `< 0` ne correspond à aucune des branches
`MRR > 0` / `MRR = 0` et tombe dans la branche par défaut **Downsell**. Conséquences, calculées par la règle :

* positif → négatif (ou plus négatif) : `_delta < 0` et `MRR ≤ 0` → **Downsell** (écart négatif) ; ce n'est pas un Churn
  (Churn exige `MRR = 0`) ;
* négatif → moins négatif ou nul : `PrevMRR > 0` est requis pour Upsell et Churn, donc branche par défaut **Downsell**
  avec un écart positif ; négatif → positif : **New** (année de création) ou, sinon, branche par défaut ; **Reactivation**
  exige `PrevMRR = 0` ;
* négatif stable (`_delta = 0`, `PrevMRR < 0`) : branche par défaut, écart nul, donc aucun mouvement ;
* le pont (Ouverture + mouvements = Clôture) et son identité restent exacts : l'écart suit `_delta` ;
* `_firstPeriod` ne retient que les mois à `MRR > 0` : un code uniquement négatif n'a pas de première période.
