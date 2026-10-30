# Base de facturation : vérification du moteur de génération

Ce document décrit la vérification du moteur (`src/modules/billing/engine/**`) contre le Revenue validé par
l'utilisateur, les règles modifiées et les écarts résiduels. Aucune donnée réelle (client, code, montant
nominatif) n'y figure : seulement des nombres et des descriptions génériques.

## Méthode

1. **Entrée MRR** : classeur MRR final (format v6, scénarios `BC` = « Board - Forecast » et `MC` =
   « Sales - Funnel »), lu par le lecteur de la Base de facturation (`readMrrFile`).
2. **Référence** : instantané réel de `Fact_Revenue` (Power BI, lecture seule, ~93 000 lignes de
   facture × période, ~3 500 lignes au niveau facture), chargé dans une base **en mémoire** puis passé à
   `buildInvoiceReference` (reclassement par Long code, plus de référentiel Forecast Excel).
3. **Génération** : `generateForecast` pour le mois de clôture 2026-09, mode HT (par défaut) et strict.
4. **Comparaison** avec le Revenue validé (feuilles `ForecastBC` / `ForecastMC`, 30 colonnes) :
   - appariement multi-ensemble des lignes sur (client normalisé, Long code, sous-catégorie normalisée,
     Invoice date, Period start/end, Sales status, `Base Amount Ex VAT`) ;
   - puis comparaison des 30 colonnes sur les lignes appariées (client, client facturé et projet comparés sans
     casse ni accents).

### Mois de clôture : écart à signaler

Le lecteur déduit **2026-08** du classeur (Summary : les mois 07 et 08 sont indiscernables, alerte
`CLOSING_AMBIGUOUS`) et signale que le **nom du fichier indique 10/2026** (`CLOSING_SOURCE_CONFLICT`). Le Revenue
validé, lui, commence en **octobre 2026**, donc une clôture **2026-09**. La réconciliation a été faite en
**forçant 2026-09**. L'utilisateur doit confirmer le mois de clôture dans l'interface (« Mois de clôture »)
avant de générer : avec la valeur déduite (2026-08), septembre 2026 serait généré en plus.

## Résultats de la réconciliation (clôture 2026-09)

Taux = lignes du Revenue validé retrouvées (même clé **et** même montant HT) / lignes du Revenue validé.

| Mesure | Avant (moteur d'origine) | Après |
|---|---|---|
| BC, mode HT : lignes appariées | 591 / 745 = 79,3 % | 633 / 745 = **85,0 %** |
| MC, mode HT : lignes appariées | 639 / 796 = 80,3 % | 681 / 796 = **85,6 %** |
| BC, mode strict | 525 / 745 = 70,5 % | 565 / 745 = 75,8 % |
| MC, mode strict | 549 / 796 = 69,0 % | 589 / 796 = 74,0 % |
| Lignes du moteur en trop (HT, BC / MC) | 91 / 106 | 98 / 113 |
| Σ HT, BC (validé 8 566 675) | 8 807 495 | 9 159 545 |

Colonnes en écart sur les lignes appariées (BC, HT ; 633 lignes) :

| Colonne | Avant | Après |
|---|---|---|
| Project | 372 | 10 |
| Deal status | 532 | 0 |
| Payment terms | 532 | 0 |
| Revenue sub-category (casse) | 76 | 0 |
| Date payment expected | 560 | 384 |
| Billable customer | 121 | 149 (voir ci-dessous) |
| VAT rate / Amount VAT / Amount Inc VAT | 74 | 61 |
| Note | 34 | 34 |

Le nombre de lignes à client facturé différent augmente car davantage de lignes sont désormais appariées ;
les écarts restants sont des corrections manuelles de l'utilisateur ou des clients nouveaux (voir plus bas).
Le taux « identique sur les 30 colonnes » (29 %) est dominé par les colonnes de données de référence
(délai de paiement, client facturé) et par les notes manuelles : il n'est pas un indicateur de la justesse
du moteur ; le taux d'appariement (clé + montant) l'est.

Le total HT du moteur dépasse celui du Revenue validé : les lignes que l'utilisateur a supprimées ou
recodées à la main (voir « Écarts résiduels ») restent générées par le moteur.

## Règles modifiées (et pourquoi)

Cause (a) = règle du moteur différente de l'attente ; (b) = données de référence ; (c) = correction manuelle.

| # | Règle | Cause | Justification |
|---|---|---|---|
| 1 | La référence **écarte les écritures `TransType = Accrual`** (option `excludeAccruals`, défaut vrai) | (b) | Ce sont des écritures d'abonnement comptable, parfois datées après la clôture : elles devenaient « la facture la plus récente » et imposaient une TVA ou un client facturé erronés. Les délais de paiement ne sont pas concernés. |
| 2 | **Client facturé et TVA** : facture la plus récente du **code projet** (toutes sous-catégories), puis valeurs habituelles du client (`customerHints`) | (b) | Le Revenue validé suit le contrat (code), pas le produit ; un code sans facture reprend le client facturé et la TVA habituels du même End customer. `CUSTOMER_UNKNOWN` n'est plus émis quand les deux sont connus. |
| 3 | **Project = projet du MRR** ; vide si le MRR n'en porte pas (« - ») | (a) | Le nom de projet des factures est souvent générique ou obsolète ; le Revenue validé reprend celui du MRR. |
| 4 | **Deal status des licences = celui du MRR** (sinon saisie, sinon vide) | (a) | Le statut des factures est historique (Backlog) ; le Revenue validé le laisse vide. Les PS gardent « Open » par défaut. |
| 5 | **Payment terms jamais repris des factures** (colonne vide) | (a) | Colonne vide dans le Revenue validé. |
| 6 | **Sous-catégorie : écriture du MRR** si elle ne diffère de celle des factures que par la casse | (b) | Évite des écarts purement typographiques. |
| 7 | **Délais de paiement : paiements Legacy écartés** (option `delaySources`, défaut `pennylane` ; `all` pour tout garder) | (b) | Mesuré sur les clients du Revenue validé : MAE du délai 13,5 j → 9,5 j, délais exacts 1 → 6 sur 25 clients. Moyenne globale 63 j (Pennylane) contre 71 j (tout). Non confirmé par l'utilisateur : voir hypothèses. |
| 8 | **Hausse de MRR en cours de période facturée d'avance** : pour un contrat trimestriel, semestriel ou annuel, l'écart positif du MRR d'un mois non facturé par rapport au MRR du mois de début de période est facturé **chaque mois** (période = le mois, Sales status `Upsell`, Note « Hausse de MRR pendant une période facturée ») | (a) | Règle observée dans le Revenue validé (dizaines de lignes, même note). Seules les hausses sont facturées : aucune baisse en cours de période n'apparaît dans le Revenue validé (pas de remboursement). |
| 9 | **MRR négatif sur un mois futur** : bloquant, sauf clients NBN / NBI (voir ci-dessous) | (a) | Règle demandée et validée. |

## Règle du MRR négatif

- Code bloquant `NEGATIVE_MRR_FUTURE` (messages FR/EN : `issues.NEGATIVE_MRR_FUTURE` dans `billing.json`,
  paramètres `label`, `amount`, `month`). Il s'applique au **MRR de clôture négatif d'un mois postérieur à
  la clôture**, pour toute ligne licence, que le mois soit facturé ou non (annuel non aligné compris). La
  décision du mois est `BLOCKED`, sans ligne produite, et le résultat n'est pas complet.
- Exception : `isNegativeAllowedCustomer(endCustomer)` (`engine/forecast/negative-mrr.ts`). La colonne
  `End customer` est comparée sans casse ni accents, **par mot entier** : « NBN », « NBN Co », « nbi »,
  « NBN-Co » passent ; « Banbnx », « NBNX », « NB N » non. Pour ces clients, le MRR négatif est facturé comme
  un montant négatif (avoir) : HT, TVA et TTC portent le signe, la décision est `READY`, la date de paiement
  prévue est calculée comme pour une facture.
- Un MRR négatif sur un mois ≤ clôture (réel) ne bloque pas. Les mouvements (Downsell, Churn) sont
  naturellement négatifs et ne sont pas concernés : seul le Closing compte. Les montants de services (PS)
  négatifs (avoirs) ne sont pas bloqués.
- Le classeur MRR final ne contient aucun MRR futur négatif hors NBN/NBI.

## Options additives de l'API du moteur

- `generateForecast(source, { …, paymentDelayMode?: "customer" | "global", scenarios?: string[] })` :
  `paymentDelayMode` (défaut `customer` : médiane client à partir de cinq factures payées, sinon médiane
  de catégorie à partir de cinq observations, puis médiane globale avec alerte). En `global`, la médiane
  globale est utilisée pour tous (sans alerte), sauf délai saisi. Les historiques Pennylane et Legacy
  sont dédupliqués par facture et bornés à la date d'arrêté ; les délais de catégories ne tiennent pas
  compte des conditions de paiement.
  `scenarios` limite la génération aux scénarios demandés (insensible à la casse) ; `codes`, `forecasts` et
  `metadata.scenarios` ne contiennent alors que ceux-ci.
- `buildInvoiceReference(lines, snapshot, today, options?)` avec `ReferenceOptions` :
  `excludeAccruals` (vrai) et `cutoff` (date ISO : ignore les factures postérieures). Le calcul de délais
  partagé utilise les sources Pennylane et Legacy.
- `isNegativeAllowedCustomer`, `NEGATIVE_MRR_CODE`, `midPeriodChange`, `MID_PERIOD_NOTE`.
  Aucun champ ni signature existant n'est retiré.

## Vérification du moteur (tests)

`engine/forecast/engine.test.ts` et `generate.test.ts` portent les cas de `test_forecast_engine.py`,
`test_billing.py` et `test_mrr_v6.py` pertinents pour la version actuelle (le référentiel Excel et ses
régimes partiels, supprimés, ne sont pas portés) : facture mensuelle le 1er, priorité Billing start date >
renouvellement, jour d'ancrage conservé, 1er mois de MRR (alerte), trimestriel / semestriel / annuel (facture
d'avance N × MRR, fin = veille), `NOT_DUE` / `NO_AMOUNT` / mode inconnu, Carry-over par exercice civil,
cumul des mouvements, reclassement interne, arrondi demi loin de zéro (positif et négatif), TVA 0 / 20 %,
TVA absente (alerte HT, blocage strict), client inconnu sans invention, délai historique / global / vide,
services, clôture inconnue ou forcée, Start date v6, résidu de MRR, source invalide. Le lecteur v6 est exercé
par la réconciliation sur le classeur réel ; ses tests Python (fixtures openpyxl) ne sont pas portés.

## Écarts résiduels (BC ; MC similaire)

Sur 745 lignes du Revenue validé, 112 ne sont pas retrouvées (le moteur en produit 98 en trop) :

| Cause | Catégorie | Lignes ref non retrouvées (≈) | Description |
|---|---|---|---|
| Lignes d'un nouveau client recodées à la main sur plusieurs codes (nouveaux contrats, ajustements) | (c) | 59 | Le moteur les génère sous le code unique du MRR ; le Revenue validé les a éclatées. |
| Lignes absentes du classeur MRR (ajoutées à la main dans le Revenue) | (c) | 15 | Aucun équivalent dans le MRR fourni. |
| Sous-catégorie corrigée à la main (faute de frappe du MRR) et ancrage reposé | (c) | 20 | Le moteur génère sous la sous-catégorie du MRR. |
| Ancrage de contrats annuels sans Start date, fixé manuellement (« observé dans l'ancien Forecast ») | (c)/(b) | ≈ 12 | Décalage de mois d'ancrage ; certaines notes du Revenue le documentent. |
| Montant HT arrondi ou recalé à la main (écart de quelques euros à quelques milliers) | (c) | 5 | |
| Lignes supprimées du Revenue (déjà facturées autrement) alors que le moteur les génère | (c) | (moteur en trop ≈ 98) | |

Colonnes de référence (lignes appariées) : **client facturé** (149) : corrections manuelles et clients
nouveaux (le Revenue validé met le client final comme client facturé et 20 % de TVA, ce que le moteur ne
devine pas : « jamais inventé ») ; **TVA** (61) : mêmes clients nouveaux ; **Date payment expected** (384) :
délais du Revenue validé issus d'un jeu de données antérieur (ou d'un défaut de 60 jours pour les clients
sans historique) ; seule la tendance est reproduite (12 clients sur 25 à ±2 jours, erreur moyenne 9,5 jours) ;
**Note** (34) : notes saisies à la main (« MAJ v2 »…) ; **Project** (10) : projet de services saisi à la main.

## Hypothèses à confirmer

1. Mois de clôture réel : 2026-09 (Revenue validé) alors que le classeur indique 2026-08 / nom du fichier 10/2026.
2. Les paiements Legacy doivent-ils être exclus des délais moyens (règle 7) ?
3. Les hausses de MRR en cours de période ne sont facturées qu'à la hausse (règle 8) ; pas d'avoir sur baisse.
4. Les clients nouveaux sans facture (TVA, client facturé) restent à compléter dans « Points à compléter » ;
   proposer 20 % et le client final par défaut est une décision produit non prise ici.
5. Les montants de PS négatifs ne sont pas bloqués (la règle vise le MRR).
