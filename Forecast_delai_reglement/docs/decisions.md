# Journal des décisions et questions ouvertes

Format : décision **confirmée** (source datée) ou **OPEN_DECISION** (à arbitrer par le
responsable Opencell/finance). Aucune hypothèse n'est présentée comme décision.

## T1 — Audit de chargement (réalisé le 22/10/2026)

### Décisions confirmées

| ID | Décision | Source |
|---|---|---|
| D-T1-01 | Le classeur source n'est jamais modifié ; lecture seule + SHA-256 avant/après. | Guide §22, Règle impérative 2 |
| D-T1-02 | Normalisation `Payment status` : `Paid`/`True` → `True`, `Unpaid`/`False` → `False`, vide/inconnu → `NA` (jamais `False`). | Guide C1 et §2.3 |
| D-T1-03 | Aucune ligne supprimée en T1 ; toute exclusion sera une étape explicite après revue. | Guide prompt D |
| D-T1-04 | Aucune modélisation en T1 ; les données ne sont pas déclarées prêtes. | Guide §22, §19 |
| D-T1-05 | Les clés candidates (`Invoice ID`, `Invoice ID + Scenario`, `Source + Invoice ID + Scenario`) sont **auditées**, pas déclarées uniques. | Spécification §4.2, T2 |

### Questions ouvertes (OPEN_DECISION)

| ID | Question | Bloque |
|---|---|---|
| OD-01 | Pour `Forecast`, quelle colonne est la date de facture prévue ? | **Résolue par D-MET-04** : `Invoice date` (plus de blocage T13) |
| OD-02 | `Date payment expected` : date théorique existante, échéance calculée ou date déjà prédite ? | Baseline B0 (T4) |
| OD-03 | `Revenue_database` ou `Query1` : quelle est la feuille de référence ? | Grain (T2) |
| OD-04 | Existe-t-il une colonne `Sales status` dans la source et quelle est sa sémantique ? | Schéma, éligibilité |
| OD-05 | Quel `Deal status` (`Open`, `Backlog`, les deux) autorise la prédiction ? | Population à prédire |
| OD-06 | Quel scénario est la référence de la prévision consolidée ? | Agrégats cash (T14) |
| OD-07 | Quelle clé garantit qu'un événement Forecast des deux scénarios est la même ligne économique ? | T2 (identité) |
| OD-08 | Comment identifier avec certitude un avoir appliqué à une facture (lettrage) ? | Labels (T3/F) |
| OD-09 | Les paiements historiques représentent-ils le règlement intégral ? | Définition de la cible (T3) |
| OD-10 | Quelle date de snapshot est disponible pour simuler une prédiction historique « telle qu'on l'aurait connue » ? | Validation as-of (T5) |

## Limites techniques consignées en T1

- `pyarrow` indisponible (réseau) : copies `data/t1/` en CSV au lieu de Parquet.
  Bascule automatique dès installation.
- Comparaison des deux feuilles par multiset de hachages sur colonnes communes :
  preuve d'écarts, pas preuve d'équivalence ligne par ligne.
- Contradictions statut/date/avoir **non résolues** en T1 (traitées en T3).

## T2 — Grain et événements (réalisé le 24/10/2026)

### Décisions confirmées

| ID | Décision | Source |
|---|---|---|
| D-T2-01 | Le grain de ligne n'est **pas** le grain facture : une facture historique (`Source + Invoice ID`) se décline en N lignes de reconnaissance mensuelle x scénarios (médiane 52 lignes/facture sur les données réelles). | Rapport T2, `t2_grain_summary.csv` |
| D-T2-02 | La table canonique historique regroupe par `Source + Invoice ID`. Tout conflit de `Date paid`/`Invoice date`/périodes au sein du groupe est marqué `REVIEW_*` avec motif — **jamais** résolu par un `max`/`min` silencieux. | Spécification §4.2, BR-06 |
| D-T2-03 | `Invoice ID` côté Forecast est un **libellé de date** (`JJ/MM/AAAA`, 26 valeurs distinctes sur 37 610 lignes), pas un identifiant : il est exclu de la clé d'événement. | Audit T2, OD-07 (confirmation partielle) |
| D-T2-04 | Clé candidate d'événement Forecast retenue pour l'**audit** (Spécification §5.1) : `Billable customer`, `End customer`, `Short code`, `Long code`, `Project`, `Revenue category`, `Revenue sub-category`, `Invoice date`, `Period start date`, `Period end date`. Scénario et montants exclus (BR-18/21). **Statut : auditée, pas confirmée** (OD-07 ouvert). | Spécification §5.1 |
| D-T2-05 | Les quasi-collisions (même sous-clé client+code+date, clé complète divergente) sont **signalées**, jamais fusionnées automatiquement (BR-19). 156 groupes détectés, champ divergent dominant : `Revenue sub-category`. | `t2_event_collisions.csv` |
| D-T2-06 | Les 607 événements présents dans les deux scénarios sont **invariants** sur les attributs contrôlés (BR-18 validé sur ce run). La prédiction pourra être calculée une fois par événement puis reportée sur les scénarios (BR-21). | `t2_event_scenario_invariance.csv` |
| D-T2-07 | 3 092 lignes Forecast ont une identité **incomplète** (`Revenue sub-category` manquante) : elles reçoivent le statut `IDENTITY_INCOMPLETE` et ne sont assignées à aucun événement canonique. Traitement à définir avant prédiction (revue ou règle métier). | `t2_identity_summary.csv` |
| D-T2-08 | Aucune ligne supprimée ni colonne source modifiée en T2 ; entrée CSV T1 vérifiée par SHA-256 avant/après. | Rapport T2, contrôles d'intégrité |

### Résultats quantitatifs T2 (run `2026-10-24`, entrée `data/t1/Revenue_database.csv`)

| Indicateur | Valeur |
|---|---:|
| Lignes historiques (Legacy/Pennylane + Invoice) | 144 376 |
| Factures canoniques | 2 415 |
| — qualité OK | 2 384 |
| — REVIEW_IDENTITY_CONFLICT | 27 |
| — REVIEW_DATE_PAID_CONFLICT | 2 |
| — REVIEW_INVOICE_DATE_CONFLICT | 2 |
| Lignes Forecast | 37 610 |
| — identité OK | 34 518 |
| — identité incomplète | 3 092 |
| Événements Forecast canoniques | 638 |
| Quasi-collisions (non fusionnées) | 156 |
| Événements multi-scénarios invariants | 607 / 607 |

### Questions ouvertes (OPEN_DECISION) — reportées ou nouvelles

| ID | Question | Bloque |
|---|---|---|
| OD-01 | Pour `Forecast`, quelle colonne est la date de facture prévue ? | **Résolue par D-MET-04** : `Invoice date` |
| OD-05 | Quel `Deal status` (`Open`, `Backlog`, les deux) autorise la prédiction ? | Population à prédire |
| OD-07 | La clé candidate (D-T2-04) est-elle la clé canonique définitive ? Les quasi-collisions sur `Revenue sub-category` sont-elles des composantes distinctes ou une clé trop fine ? | Prédiction une fois par événement, T3/T13 |
| OD-08 | Comment identifier avec certitude un avoir appliqué à une facture (lettrage) ? | Labels (T3) |
| OD-09 | Les paiements historiques représentent-ils le règlement intégral ? | Définition de la cible (T3) |

### Limites techniques consignées en T2

- La clé d'événement est **auditée**, pas validée par le métier : les tables T2
  sont des artefacts de travail, pas une vérité définitive.
- Les 3 092 lignes `IDENTITY_INCOMPLETE` réduisent la couverture des événements
  préditibles tant qu'une règle métier n'est pas confirmée.
- `pyarrow` toujours indisponible : tables T2 en CSV.
- Aucune censure, durée de règlement ni cible n'est construite en T2 (T3).

## T3 — Cibles de survie (réalisé le 24/10/2026)

### Décisions confirmées

| ID | Décision | Source |
|---|---|---|
| D-T3-01 | Clôture par défaut **2026-09** (dernier jour du mois de l'arrêté source `20260930`). Paramètre `YYYY-MM` explicite, reconstruit toutes les cibles à chaque changement. | Spécification §2.3 |
| D-T3-02 | Formules de cible (Spécification §3.1) : payée au plus tard à la clôture → `event=1`, `duration_days=(Date paid−Invoice date).days` ; ouverte ou payée après → censure `event=0`, suivi=`(cutoff−Invoice date).days`. `Invoice date` > clôture → aucune cible à cette origine. | Spécification §3.1 (tableau des formules) |
| D-T3-03 | États de cible (§6.1) : `CANDIDATE`, `CENSORED`, `REVIEW`, `EXCLUDED_LABEL`, `OUT_OF_SCOPE`. Chaque non-candidat porte un `target_reason` explicite. | Spécification §6.1 |
| D-T3-04 | Aucune correction silencieuse (BR-06) : `Paid` sans `Date paid`, `Date paid < Invoice date`, statut inconnu, conflit d'identité canonique → `REVIEW` ou `EXCLUDED_LABEL` avec motif, jamais un `max`/`min` ou une imputation. | BR-05, BR-06, Spécification §6.2 |
| D-T3-05 | Aucun plafond de durée (BR-07) : durée médiane 60 j, max 884 j conservée. | BR-07 |
| D-T3-06 | Les lignes Forecast et `Legacy+TransType=Forecast` n'entrent **jamais** dans les cibles (BR-03). | BR-03 |
| D-T3-07 | Contrôle automatisé TST-04/BR-03 à chaque exécution : 0 violation sur le run réel. Sortie code retour non nulle si violation. | Critère T3, TST-04 |
| D-T3-08 | Contrôle de sensibilité censure sur 3 clôtures (`2025-09`, `2026-03`, `2026-09`) pour démontrer le comportement de la censure (critère T3 « règles de censure testées »). T5 utilisera un rolling complet. | Critère T3 |
| D-T3-09 | `Payment status` attaché au niveau facture canonique (constant dans le groupe `Source+Invoice ID`, vérifié sur données réelles : 0 non-unicité). | Données T3 |

### Résultats quantitatifs T3 (run `2026-10-24`, clôture `2026-09`)

| Indicateur | Valeur |
|---|---:|
| Cibles construites | 2 415 |
| `CANDIDATE` (event=1) | 2 217 |
| `CENSORED` (event=0) | 112 |
| `EXCLUDED_LABEL` (`PAYMENT_BEFORE_INVOICE_DATE`) | 33 |
| `REVIEW` (27 identité + 22 Paid sans date + 4 conflits dates) | 53 |
| Durée médiane paiements observés | 60 j (min 0, max 884) |
| Suivi médian des censures | 90 j (min 21, max 329) |
| Violations d'acceptation (TST-04, BR-03) | **0** |

### Questions ouvertes (OPEN_DECISION) — reportées

| ID | Question | Bloque |
|---|---|---|
| OD-01 | Pour `Forecast`, quelle colonne est la date de facture prévue ? | **Résolue par D-MET-04** : `Invoice date` |
| OD-05 | Quel `Deal status` autorise la prédiction ? | Population à prédire |
| OD-07 | La clé candidate T2 est-elle la clé canonique définitive ? | Prédiction une fois par événement, T13 |
| OD-08 | Comment identifier avec certitude un avoir appliqué à une facture (lettrage) ? | Réconciliation des 33 EXCLUDED_LABEL et revues |
| OD-09 | Les paiements historiques représentent-ils le règlement intégral ? | Définition de la cible, validation finale |

### Limites techniques consignées en T3

- Les 53 `REVIEW` et 33 `EXCLUDED_LABEL` doivent être réconciliés à la source
  comptable avant toute publication (Spécification §6.2).
- La cible repose sur `Date paid` observée ; sans lettrage (OD-08), un avoir
  interprété à tort comme un règlement resterait invisible dans les labels.
- Aucune variable explicative n'est construite (T6) ; aucune censure n'est
  « corrigée » par imputation.
- `pyarrow` toujours indisponible : tables T3 en CSV.
- Aucune modélisation n'est exécutée en T3 ; les données restent non déclarées
  prêtes.

## T4 - EDA et baselines (réalisé le 24/10/2026)

### Décisions confirmées

| ID | Décision | Source |
|---|---|---|
| D-T4-01 | L'EDA et les baselines sont calculées depuis la copie T1 `data/t1/Revenue_database.csv` (SHA-256 vérifié, entrée inchangée) ; la provenance du classeur source reste celle du rapport T1. | Rapport T4, intégrité d'entrée |
| D-T4-02 | B0 est opérationnalisée comme `(Date payment expected - Invoice date).days`, uniquement comme **comparateur provisoire**. Sa sémantique métier reste ouverte (OD-02) ; B0 n'entre jamais dans la matrice de features. | Spécification §8.1, OD-02 |
| D-T4-03 | B1 = médiane globale, B2 = médiane par catégorie de revenu, B3 = médiane client. Elles sont ajustées **uniquement sur les paiements observés** (`event=1`) du train, sans imputation ni plafond. | Guide §I, BR-07 |
| D-T4-04 | B3 applique un repli explicite client → catégorie → global. Le seuil d'historique client est **5 par défaut, provisoire** ; la sensibilité 1/3/5/10/20 est publiée sans sélection. | Rapport T4, `t4_client_threshold_sensitivity.csv` |
| D-T4-05 | Le holdout T4 `train_end=2025-12` → `cutoff=2026-09` est **exploratoire et non gelé** ; il ne remplace pas le protocole temporel de T5. | Guide §I, critère T4 |
| D-T4-06 | Les métriques de date (MAE, MedAE, RMSE, biais, ±7/±15/±30 j) sont calculées sur les seuls paiements observés du test, avec support et couverture rapportés par méthode. Aucune métrique de survie ni de cash n'est calculée en T4. | Spécification §9.4, guide §I |
| D-T4-07 | Les clients sont pseudonymisés par SHA-256 tronqué (`CL-` + 10 hex) ; aucun nom client n'est écrit dans les tables, le JSON du modèle ou les figures. Le mapping n'est pas persisté. | Guide §D7, BR-22 |
| D-T4-08 | Un conflit de client, catégorie, termes ou date théorique au sein d'une facture est signalé (`client_id` nul, `REVIEW_CONFLICT`) ; aucune valeur n'est choisie silencieusement. Les états T3 ne sont ni supprimés ni réétiquetés. | BR-05/06/17 |
| D-T4-09 | Aucun modèle de survie, aucun sélecteur et aucune conclusion de supériorité ne sont produits. B0/B3 ne sont pas déclarés gagnants sur ce holdout exploratoire. | Guide §I, critère T4 |
| D-T4-10 | Les prédictions par facture et le modèle de médianes sont conservés (`data/t4/t4_baseline_predictions.csv`, `median_baselines.json`) pour audit et reproduction. | Guide §D7 |

### Résultats quantitatifs T4 (run `2026-10-24`, `train_end=2025-12`, `cutoff=2026-09`)

| Indicateur | Valeur |
|---|---:|
| Factures du train (paiements observés) | 2 015 |
| Clients éligibles B3 (seuil 5) | 50 |
| Factures de test (CANDIDATE + CENSORED) | 253 |
| Paiements de test observés | 144 |
| Clients distincts observés dans le test | 24 |
| Taux de censure global (toutes cibles labellisées) | 4,8 % |
| Délai médian observé | 60 j (p90 = 105 j, max 884 j) |
| B0 — MAE / MedAE / biais | 12,74 j / 7 j / −0,91 j |
| B1 — MAE / MedAE / biais | 17,58 j / 11,5 j / +6,26 j |
| B2 — MAE / MedAE / biais | 15,41 j / 10 j / +4,15 j |
| B3 — MAE / MedAE / biais | 12,62 j / 9 j / +4,99 j |
| B3 — repli client / catégorie | 92,9 % / 7,1 % |
| Contrôles T4 en échec | **0** |

### Questions ouvertes (OPEN_DECISION) — reportées ou nouvelles

| ID | Question | Bloque |
|---|---|---|
| OD-02 | `Date payment expected` est-elle une date théorique existante, une échéance calculée ou une date déjà prédite ? | Interprétation de B0 et de tout futur comparateur |
| OD-08 | Comment identifier avec certitude un avoir appliqué à une facture (lettrage) ? | Réconciliation des 33 `EXCLUDED_LABEL` et des revues |
| OD-09 | Les paiements historiques représentent-ils le règlement intégral ? | Définition de la cible, validation finale |
| OD-10 | Quelle date de snapshot permet de simuler une prédiction « telle qu'on l'aurait connue » ? | Protocole as-of de T5 |
| OD-11 | Le seuil d'historique client (5 par défaut) doit-il être gelé sur une validation interne plutôt que choisi sur le test final ? | B3 et features client de T6 |

### Limites techniques consignées en T4

- Les médianes B1/B2/B3 ignorent la censure du train : les paiements non observés
  à l'origine sont exclus, ce qui peut sous-estimer les délais. Kaplan-Meier sera
  évalué en T7.
- B0 n'est disponible que lorsque `Date payment expected` existe ; sa couverture
  historique est faible (termes de paiement manquants à 59,8 %) et sa sémantique
  n'est pas confirmée (OD-02).
- Le holdout T4 ne contient que 144 paiements observés et 24 clients : les écarts
  entre méthodes sont descriptifs, sans intervalle de confiance (T11).
- Aucune métrique de cash mensuel n'est calculée : l'arbitrage du grain et des
  montants est reporté à T14.
- Aucun modèle de survie, aucun sélecteur et aucune prédiction Forecast ne sont
  produits en T4 ; les données restent non déclarées prêtes.

## Clarifications métier (24/10/2026)

| ID | Instruction / décision | Statut | Preuve ou limite |
|---|---|---|---|
| D-MET-01 | La date de facturation prévue des lignes Forecast est `Due date`. | **Remplacée par D-MET-04** | `Due date` est vide sur **37 610 / 37 610** lignes Forecast ; `Invoice date` est renseignée sur **37 610 / 37 610** et porte les dates mensuelles prévues (2026-10 à 2027-12). Aucune date n'est inventée. |
| D-MET-02 | **Tous les `Deal status`** autorisent la prédiction. | **Confirmée** | Valeurs observées côté Forecast : `Backlog` 35 220, `Open` 2 390. Aucun filtre `Deal status` ne doit être ajouté ; les autres conditions (Source Forecast, Unpaid, date future, identité) restent obligatoires. Résout OD-05. |
| D-MET-03 | Pour un même événement canonique, la **date prédite doit être identique** sur tous les scénarios (P50 et quantiles). | **Confirmée** | Spécification §5.2, BR-18/BR-21 ; contrôle T2 : 607 / 607 événements multi-scénarios invariants. La prédiction est calculée une fois par événement puis reportée. |
| D-MET-04 | La date de facturation prévue côté Forecast est **`Invoice date`** ; `Due date` n'est pas utilisée. | **Confirmée le 24/10/2026** | Décision explicite du métier après constat : `Due date` vide sur **37 610 / 37 610** lignes Forecast, `Invoice date` renseignée sur **37 610 / 37 610**. Résout OD-01. La clé d'événement T2 utilise déjà `Invoice date` ; aucun basculement vers `Due date` ne doit être introduit. |

Conséquence : OD-01 et OD-05 sont résolues. La date de facturation prévue
Forecast est `Invoice date` pour T13 et l'éligibilité BR-01. `Date paid` reste
une cible historique et ne doit jamais devenir une variable explicative.

## T5 - Validation temporelle (réalisé le 24/10/2026)

### Décisions confirmées

| ID | Décision | Source |
|---|---|---|
| D-T5-01 | Protocole gelé `T5-TEMPORAL-V1` en trois blocs disjoints : sélection 2015-2024, calibration 2025, test final 2026-01-01 → 2026-09-30. Le bloc sélection contient deux plis internes : S1 (train ≤ 2022-12-31 → validation 2023) et S2 (train ≤ 2023-12-31 → validation 2024). | Spécification T5, guide §L1 |
| D-T5-02 | Chaque facture canonique est affectée par `canonical_Invoice date`. Ses cibles sont recalculées à la clôture de chaque partition ; les paiements postérieurs à la clôture du train sont recensurés (`event=0`). Aucune censure future n'est révélée au train. | Guide §L1, TST-04/TST-13 |
| D-T5-03 | Aucune facture n'est réutilisée entre les trois blocs principaux. Dans chaque pli/bloc, train et évaluation sont disjoints. Les plis internes de sélection peuvent réutiliser le début de l'historique, jamais la validation d'un autre pli. | Critère T5, TST-13 |
| D-T5-04 | Le test final 2026 est gelé pour T5 et les étapes suivantes. Aucun modèle, seuil ou intervalle n'est sélectionné/calibré dessus. Le holdout T4 (2026) était exploratoire (baselines uniquement) ; il est documenté comme déjà observé, sans sélection finale. | Guide §L1, D-T4-05 |
| D-T5-05 | La calibration 2025 est séparée de la sélection et du test. Le train du bloc test s'arrête au 2025-12-31 ; aucun label 2026 n'entre dans ce train. | Guide §L1, critère T5 |
| D-T5-06 | Seuils de support gelés : ≥ 50 paiements observés par train, ≥ 20 paiements et ≥ 5 clients observés par évaluation. Un échec est traité comme un manque de données, jamais contourné. | Critère T5, guide §L1 |
| D-T5-07 | Le protocole et les partitions sont identifiés par trois empreintes SHA-256 : protocole, blocs principaux, affectations complètes. Toute modification des bornes ou des affectations change l'empreinte. | Critère T5 « protocole gelé avec empreinte » |
| D-T5-08 | Aucun modèle de survie, aucun sélecteur, aucune métrique de performance et aucun quantile ne sont produits en T5. Les données restent non déclarées prêtes. | Guide §L1, critère T5 |
| D-T5-09 | Les snapshots historiques exacts n'étant pas disponibles (OD-10), l'as-of est reconstruit depuis `Date paid` et les clôtures de partition ; c'est une approximation documentée, pas un snapshot de production. | OD-10, guide §G2 |
| D-T5-10 | Les attributs client des partitions sont pseudonymisés (`CL-` + SHA-256 tronqué) ; aucun nom client n'est écrit dans les tables T5. | BR-22 |

### Résultats quantitatifs T5 (run `93587dbf1b2c`, données réelles)

| Indicateur | Valeur |
|---|---:|
| Factures canoniques affectées | 2 415 |
| Lignes d'affectation (toutes partitions) | 7 737 |
| Empreinte protocole | `81e7a3b99dd927d5f206ca3882be17abc175db61f46ef6d9464f2d9808f6ab29` |
| Empreinte blocs principaux | `9484d62d9c3c7efab2e21b7e8941183c6bb9fe26ded1251f1bd6a466eb5dca41` |
| Empreinte affectations | `651ac92671c80234b64c52044e0520353e470e8a3a0e44d5fe01750021083a65` |
| Sélection — factures / observés / censurés | 1 757 / 1 616 / 58 |
| Sélection — clients observés | 61 |
| Calibration 2025 — factures / observés / censurés | 405 / 342 / 60 |
| Calibration — clients observés | 27 |
| Test 2026 — factures / observés / censurés | 253 / 144 / 109 |
| Test 2026 — clients observés | 24 |
| Taux de censure du test 2026 | 43,1 % |
| Contrôles de séparation/fuite/support | **10 / 10 PASS** |
| Durée d'exécution | 27,7 s |

Détail des plis de sélection :

| Pli | Rôle | Factures | Observés | Censurés | Clients observés |
|---|---|---:|---:|---:|---:|
| S1 | train ≤ 2022-12-31 | 994 | 863 | 85 | 52 |
| S1 | validation 2023 | 409 | 331 | 53 | 26 |
| S2 | train ≤ 2023-12-31 | 1 403 | 1 279 | 53 | 53 |
| S2 | validation 2024 | 354 | 284 | 58 | 30 |

### Questions ouvertes (OPEN_DECISION) — mises à jour

| ID | Question | Statut / bloque |
|---|---|---|
| OD-01 | `Due date` désignée par le métier mais vide sur 100 % des lignes Forecast ; `Invoice date` est renseignée sur 100 %. | **Résolue** par D-MET-04 : `Invoice date` |
| OD-05 | Quels `Deal status` autorisent la prédiction ? | **Résolue** par D-MET-02 : tous |
| OD-07 | La clé d'événement Forecast auditée en T2 est-elle définitive ? | Ouverte — T13 |
| OD-08 | Lettrage des avoirs | Ouverte — réconciliation des labels |
| OD-09 | Les paiements représentent-ils le règlement intégral ? | Ouverte — validation finale |
| OD-10 | Date de snapshot disponible | **Partiellement traitée** : T5 reconstruit l'as-of par recensure, sans snapshot natif ; à confirmer pour la production |
| OD-11 | Seuil d'historique client (5 par défaut) | À geler sur la sélection/calibration T5, pas sur le test 2026 |

### Limites techniques consignées en T5

- L'as-of est reconstruit depuis `Date paid` ; si un paiement a été enregistré
  avec retard dans la source, l'état « connu à la clôture » peut être trop
  favorable. Aucun snapshot natif n'est disponible (OD-10).
- Le test 2026 contient 109 censurés sur 253 factures (43,1 %) : les métriques
  de date devront être calculées sur les 144 observés et la censure devra être
  évaluée séparément (T7/T11).
- Le test 2026 a déjà été observé par le holdout exploratoire T4 ; il reste
  gelé pour la sélection, mais ne peut pas être présenté comme jamais vu.
- Aucun modèle, seuil, quantile ou métrique de performance n'est produit en T5.

## T6 - Features as-of (réalisé le 24/10/2026)

### Décisions confirmées

| ID | Décision | Source |
|---|---|---|
| D-T6-01 | La coupure des features est la **veille de la date de facture** de chaque facture cible. Seules les factures antérieures et les paiements connus à cette date sont utilisés. | Guide §H, spécification T6 |
| D-T6-02 | La facture cible est **exclue de son propre historique**. Un paiement postérieur à la coupure reste une facture ouverte à cette origine, jamais un délai observé. | BR-08, TST-04 |
| D-T6-03 | Les **montants, devises, statuts, `Date paid`, `Date payment expected`, `Collections`, `VATAR_*`, scénarios et dérivés de la cible** sont exclus de X. Les montants seront arbitrés en T14. | Spécification tableau 9, BR-09, BR-20 |
| D-T6-04 | `Payment terms` est conservé comme diagnostic historique mais **exclu de la matrice primaire** : absent du Forecast, il ne doit pas être imputé par une constante. | Spécification tableau 14 |
| D-T6-05 | Les conflits de client, catégorie, sous-catégorie, code ou projet sont signalés (`REVIEW_CONFLICT` ou indicateur dédié) ; aucune valeur n'est choisie silencieusement. Les clients restent pseudonymisés. | BR-17, BR-19, BR-22 |
| D-T6-06 | Aucune imputation n'est faite en T6 : les valeurs manquantes restent visibles. T7/T8 devront documenter une règle explicite. | Guide §H |
| D-T6-07 | Le dictionnaire est versionné `T6-FEATURES-V1` ; il couvre **27 features primaires** et documente les champs exclus avec leur risque de fuite. | T6 « dictionnaire des variables » |
| D-T6-08 | Le contrôle anti-fuite décale **tous les paiements postérieurs au pivot** `2024-12-31` de 90 jours et exige que les features des factures antérieures restent identiques. | TST-03, guide §H |

### Résultats quantitatifs T6 (run `a1b2358f57ec`, données réelles)

| Indicateur | Valeur |
|---|---:|
| Factures canoniques avec attributs statiques | 2 415 |
| Lignes de features (toutes partitions) | 7 737 |
| Lignes éligibles au modèle | 7 411 |
| Lignes avec historique client | 6 913 |
| Lignes sans historique client | 824 |
| Features primaires | 27 |
| Partitions T5 écrites | 8 |
| Contrôles T6 | **10 / 10 PASS** |
| Différences après décalage des paiements futurs | **0** |
| Durée d'exécution | 124,4 s |

Les features primaires couvrent le client, la catégorie/sous-catégorie, le
préfixe de code SU/PS, le projet, le calendrier de facture et l'historique
client/catégorie (volume, médiane, moyenne, P90, dispersion, part > 30 jours,
dernier délai, tendance récente, ancienneté). Les sorties sont dans `data/t6/`
et `data/reports/eda/t6_*` ; le notebook est `notebooks/06_features.ipynb`.

### Limites techniques consignées en T6

- L'as-of reste reconstruit depuis `Date paid` (OD-10) : un paiement enregistré
  avec retard dans la source peut apparaître plus tôt qu'il n'était connu.
- 824 lignes n'ont aucun paiement client antérieur : leurs features d'historique
  restent manquantes, sans imputation.
- Les features de catégorie incluent `REVIEW_CONFLICT` dans les compteurs de
  volume client mais pas dans l'historique de catégorie.
- Aucun modèle, seuil, quantile ou métrique de performance n'est produit en T6.

## T7 - Kaplan-Meier (réalisé le 24/10/2026)

### Décisions confirmées

| ID | Décision | Source |
|---|---|---|
| D-T7-01 | L'estimateur Kaplan-Meier est implémenté **sans dépendance à lifelines** : produit de Kaplan-Meier, variance de Greenwood et intervalle de confiance log-log. La censure à droite est conservée, jamais traitée comme un paiement. | Spécification T7, guide J1 |
| D-T7-02 | Les courbes sont ajustées séparément au niveau **global**, **catégorie** et **client** sur chaque train de développement T5 (S1, S2, calibration). Le test 2026 n'entre dans aucun ajustement. | Spécification 8.2 |
| D-T7-03 | Les quantiles produits sont **P10, P50 et P90** : P10 quand `S(t) <= 0,90`, P50 quand `S(t) <= 0,50`, P90 quand `S(t) <= 0,10`. Aucun quantile n'est extrapolé après le dernier temps de support ; il reste vide avec un statut et une raison. | Spécification T7, TST-13 |
| D-T7-04 | Le repli est choisi sur le **P50** : client si le support est suffisant, sinon catégorie, sinon global. P10 et P90 sont lus sur la même courbe que le P50 retenu pour garantir la cohérence et la monotonie. | Spécification 8.2 |
| D-T7-05 | Seuils de support **provisoires**, fixés avant lecture du test : global 20 observations / 20 événements, catégorie 20 / 10, client 10 / 5. Un groupe insuffisant n'est pas utilisé. | Guide J1, T7 |
| D-T7-06 | Les prédictions et scores T7 portent uniquement sur les validations de sélection et la calibration. Le test final 2026 reste gelé ; aucun seuil n'est réglé sur le test. | D-T5-04, guide L1 |
| D-T7-07 | T7 ne sélectionne ni ne publie de modèle final. Kaplan-Meier sert de référence interprétable et de baseline de survie pour T8/T9. | Guide J1, spécification T7 |
| D-T7-08 | Les scores de date portent uniquement sur les paiements observés (`event=1`). Les lignes censurées restent dans l'estimation Kaplan-Meier mais sont exclues du calcul des MAE et biais. Cette règle a été corrigée le 24/10/2026 : la première exécution T7 incluait à tort les durées de suivi censurées dans les scores. | Spécification §9.5, guide J1 |

### Résultats quantitatifs T7 (run `2bdeb63d7708`, données réelles)

| Indicateur | Valeur |
|---|---:|
| Lignes T6 lues | 7 737 |
| Lignes éligibles | 7 411 |
| Lignes de train de développement | 3 954 |
| Paiements observés (train) / censurés (train) | 3 758 / 196 |
| Partitions d'ajustement / d'évaluation | 3 / 3 |
| Clients / catégories dans les trains de développement | 61 / 5 |
| Lignes de développement prédites | 1 128 |
| Paiements observés en développement | 957 |
| Lignes test 2026 exclues | 2 415 |
| Courbes Kaplan-Meier écrites | 3 732 |
| Quantiles de groupe écrits | 549 |
| P50 disponibles / indisponibles au niveau ligne | 1 128 / 0 |
| Repli P50 : client / catégorie / global | 950 / 174 / 4 |
| Contrôles T7 | **10 / 10 PASS** |
| Durée d'exécution | 8,9 s |

Les statuts de quantiles portent sur les **groupes ajustés**, pas sur les lignes
prédites : 74 groupes sont insuffisamment soutenus et un groupe n'atteint pas le
P50/P90 dans son support. Le repli hiérarchique fournit néanmoins un P50 pour
toutes les lignes de développement.

| Partition évaluée | MAE KM P50 | MAE B3 client | Gain KM vs B3 | Biais KM |
|---|---:|---:|---:|---:|
| Validation S1 | 14,19 j | 14,48 j | +2,02 % | -3,49 j |
| Validation S2 | 19,51 j | 19,43 j | -0,37 % | -8,99 j |
| Calibration 2025 | 17,68 j | 17,77 j | +0,50 % | +0,19 j |
| Développement consolidé | 17,01 j | 17,13 j | +0,65 % | -3,81 j |

Le P50 Kaplan-Meier est très proche de la médiane client B3 et ne la dépasse
pas de façon stable. T7 ne justifie donc pas un remplacement du benchmark ;
son apport principal est la distribution conditionnelle, les quantiles et la
gestion explicite de la censure.

### Limites techniques consignées en T7

- Les seuils de support sont provisoires et devront être confirmés sur la
  calibration, jamais sur le test 2026.
- Le repli est décidé sur le P50 ; les quantiles P10/P90 d'un groupe soutenu
  peuvent rester non atteints et sont alors indisponibles.
- L'as-of reste reconstruit depuis `Date paid` (OD-10), avec le risque de retard
  d'enregistrement déjà documenté en T5/T6.
- Le test 2026 a déjà été observé par le holdout exploratoire T4 ; il reste gelé
  pour la sélection et la calibration.
- Cox et Random Survival Forest ne sont pas implémentés en T7 (T8/T9).

## T8 - Cox pénalisé (réalisé le 24/10/2026)

### Décisions confirmées

| ID | Décision | Source |
|---|---|---|
| D-T8-01 | Le Cox à hasards proportionnels est implémenté **sans lifelines** (indisponible sur le poste) : vraisemblance partielle de Breslow, gradient, information observée, Newton-Raphson avec recherche linéaire et pénalisation ridge. La censure est conservée. | Guide J2, spécification T8 |
| D-T8-02 | Le modèle est **poolé** (un seul jeu de coefficients par train), pas un Cox par client. `client_id` est exclu : l'historique client de T6 et Kaplan-Meier couvrent déjà l'effet client. | Guide J2, D-T7-02 |
| D-T8-03 | Features numériques : les 22 variables as-of de T6. Features catégorielles : `revenue_category` et `project`. `revenue_sub_category` est exclue (~52 % de valeurs nulles). | T6, spécification T8 |
| D-T8-04 | `code_prefix` est exclu du Cox : parfaitement colinéaire avec `revenue_category` dans les trains de développement (|r| = 1,0 constaté avant le test). Les niveaux rares sont regroupés sous `OTHER` avec un seuil de 30 lignes ; un niveau `MISSING` est conservé. | Diagnostic T8, D-T6 |
| D-T8-05 | Imputation numérique par la **médiane du train**, puis standardisation (moyenne et écart-type du train). Les variables constantes dans le train sont retirées. Aucune imputation n'est faite sur la cible ni sur le test. | D-T6-06, spécification T8 |
| D-T8-06 | Pénalisation ridge fixée a priori à **1,0**, sans recherche de grille sur les validations. Un coefficient n'est jamais converti directement en jours : les dates proviennent des quantiles de la survie de base conditionnelle. | Guide J2 |
| D-T8-07 | Les diagnostics couvrent convergence, colinéarité, proportionalité (approximation par corrélation des résidus de Schoenfeld avec le temps, seuil de Bonferroni), stabilité sur deux moitiés temporelles et observations influentes (DFBETA standardisé). Un signalement PH est un avertissement, pas une preuve. | Guide J2 |
| D-T8-08 | Les scores de date portent uniquement sur les **957 paiements observés** de développement. Les 171 lignes censurées restent dans les ajustements mais hors MAE/biais. | D-T7-08, spécification §9.5 |
| D-T8-09 | T8 ne sélectionne ni ne publie de modèle final. Le test 2026 n'est ni ajusté, ni prédit, ni score. | Guide J2, D-T5-04 |

### Résultats quantitatifs T8 (run `d534a73331d8`, données réelles)

| Indicateur | Valeur |
|---|---:|
| Lignes T6 lues | 7 737 |
| Lignes éligibles | 7 411 |
| Lignes de train de développement | 3 954 |
| Paiements observés (train) / censurés (train) | 3 758 / 196 |
| Partitions d'ajustement / d'évaluation | 3 / 3 |
| Variables retenues (selon partition) | 34 à 39 |
| Coefficients écrits | 111 |
| Lignes de développement prédites | 1 128 |
| Paiements observés en développement | 957 |
| P50 Cox estimés / indisponibles | 1 128 / 0 |
| Lignes test 2026 exclues | 2 415 |
| Contrôles T8 | **12 / 12 PASS** |
| Durée d'exécution | 11,4 s |

| Partition évaluée | MAE Cox P50 | MAE KM P50 | MAE B3 client | Biais Cox |
|---|---:|---:|---:|---:|
| Validation S1 | 18,38 j | 14,19 j | 14,48 j | -0,81 j |
| Validation S2 | 24,76 j | 19,51 j | 19,43 j | -16,57 j |
| Calibration 2025 | 17,76 j | 17,68 j | 17,77 j | +2,66 j |
| Développement consolidé | 20,05 j | 17,01 j | 17,13 j | -4,24 j |

Le Cox ne bat ni Kaplan-Meier ni la médiane client B3. Il est proche de KM sur
la calibration, mais nettement moins bon sur S1 et S2, avec un biais négatif
fort sur S2. Les diagnostics expliquent en partie ce résultat : colinéarité
résiduelle élevée (`client_n_prior_invoices` / `client_n_prior_observed`,
|r| ≈ 0,99), nombreux signalements de proportionalité sur les features
d'historique client, et stabilité temporelle faible (changements de signe entre
les moitiés, surtout sur S2). T8 ne justifie donc pas de retenir Cox pour la
suite ; il fournit une référence Pénalisée documentée et des diagnostics.

### Limites techniques consignées en T8

- `lifelines` n'est pas installé : l'implémentation est locale et ne couvre pas
  les variantes de test PH complètes (Schoenfeld formel, martingale residuals).
- Le diagnostic PH par corrélation avec le temps est une approximation ; les
  p-values ne doivent pas être lues comme un test de signification définitif.
- La stabilité compare deux moitiés temporelles du train, pas des rééchantillons
  bootstrap ; elle signale une instabilité sans quantifier d'intervalle.
- La pénalisation ridge est fixe ; aucune grille n'a été optimisée, pour éviter
  une sélection prématurée sur les validations.
- Les quantiles P10/P90 peuvent être très éloignés sur les profils à faible
  risque ou à support court ; ils restent conditionnels au modèle et à sa
  survie de base.
- Le test 2026 reste gelé. Cox et Random Survival Forest (sous-tâche J3) ne sont
  pas départagés en T8.

## T9 - Random Survival Forest challenger (realise le 24/10/2026)

### Decisions confirmees

| ID | Decision | Source |
|---|---|---|
| D-T9-01 | Le RSF est implemente **sans scikit-survival** (indisponible) : foret de survie locale, tirage bootstrap, coupures par score de log-rank et feuilles de Nelson-Aalen. La censure est conservee dans les feuilles. | Specification T9, guide J3 |
| D-T9-02 | Le RSF est un **challenger hors production par defaut**. Il ne remplace ni Kaplan-Meier ni les medianes en T9 et ne fait l'objet d'aucune selection finale. | Guide J3, D-T8-09 |
| D-T9-03 | Hyperparametres fixes **a priori** : 50 arbres, profondeur 9, feuille minimale 20 observations, 8 evenements par noeud, 5 variables tirees par noeud, 6 points de coupure, graine 20261024. Aucune grille n'est optimisee sur les validations ni sur le test. | Specification T9, D-T5-04 |
| D-T9-04 | Variables : les 22 numeriques as-of et les 2 categorielles de T8 (`revenue_category`, `project`). `client_id`, `revenue_sub_category` et `code_prefix` sont exclus pour les memes raisons qu'en T8. Les champs interdits de T8 restent interdits. | T8, T6, D-T8-03/04 |
| D-T9-05 | Les quantiles P10/P50/P90 proviennent de la survie moyenne de l'ensemble sur la grille des temps d'evenement du train. Un quantile non atteint reste vide avec statut `NOT_REACHED_IN_SUPPORT` ; aucune extrapolation. | Specification T9, TST-12 |
| D-T9-06 | Les scores de date portent uniquement sur les **957 paiements observes** de developpement. Les 171 lignes censurees restent dans les ajustements mais hors MAE/biais. | D-T7-08, specification §9.5 |
| D-T9-07 | Le test final 2026 n'est ni ajuste, ni predit, ni score. Trois forets sont ajustees sur les trains de developpement S1, S2 et calibration. | D-T5-04, guide L1 |
| D-T9-08 | La reference Cox T8 est jointe sur les memes factures et partitions (`1128 / 1128` lignes appariees) pour une comparaison equitable. | Specification §9.5 |
| D-T9-09 | Le resultat RSF ne justifie pas un remplacement : gain consolide de **+0,57 % vs KM** et **+1,22 % vs B3**, inferieur au seuil de remplacement de 2 %, avec une degradation en S2. | Specification §10.1, guide J3 |

### Resultats quantitatifs T9 (run `dec62dd986fe`, donnees reelles)

| Indicateur | Valeur |
|---|---:|
| Lignes T6 lues | 7 737 |
| Lignes eligibles | 7 411 |
| Lignes de train de developpement | 3 954 |
| Paiements observes (train) / censures (train) | 3 758 / 196 |
| Forets ajustees / arbres construits | 3 / 150 |
| Features de conception | 41 (23 groupes) |
| Lignes de developpement predites | 1 128 |
| Paiements observes en developpement | 957 |
| P50 RSF estimes / indisponibles | 1 128 / 0 |
| Controles T9 | **13 / 13 PASS** |
| Duree d'execution | 25,6 s |

| Partition evaluee | MAE RSF P50 | MAE KM P50 | MAE B3 client | Biais RSF |
|---|---:|---:|---:|---:|
| Validation S1 | 14,11 j | 14,19 j | 14,48 j | -5,88 j |
| Validation S2 | 20,37 j | 19,51 j | 19,43 j | -11,41 j |
| Calibration 2025 | 16,76 j | 17,68 j | 17,77 j | -2,40 j |
| Developpement consolide | 16,92 j | 17,01 j | 17,13 j | -6,28 j |

Le RSF ameliore legerement KM et B3 en S1 et sur la calibration, mais se degrade
en S2. Le gain consolide (+0,57 % vs KM, +1,22 % vs B3) n'est pas stable et
reste sous le seuil de remplacement de 2 %. Son biais negatif consolide
(-6,28 j) est plus fort que celui de KM (-3,81 j). T9 ne le retient donc pas
comme modele final.

### Limites techniques consignees en T9

- L'implementation locale n'est pas un RSF de reference : elle ne fournit ni
  VIMP, ni mortalite predictible, ni intervalles bootstrap natifs. Les
  importances sont de simples comptages de coupures, biaises vers les variables
  a forte cardinalite.
- Les hyperparametres sont fixes a priori et non optimises ; le resultat ne
  prouve pas qu'un autre reglage serait meilleur ou pire.
- Les quantiles sont conditionnels au support observe et a la survie moyenne ;
  ils ne sont pas extrapoles et ne constituent pas une garantie.
- L'as-of reste reconstruit depuis `Date paid` (OD-10) : un paiement enregistre
  avec retard peut apparaitre plus tot qu'il n'etait connu.
- Le test 2026 a deja ete observe par le holdout exploratoire T4 ; il reste gele
  pour la selection et la calibration.
- Aucun modele n'est publie ni active en T9 ; T10/T11/T12 trancheront les
  intervalles, la comparaison finale et l'arbitre.

## T10�T16 � livraison du 25/10/2026

Les modules de calibration, d�arbitrage, de pr�diction Forecast, de mesure cash et de suivi prospectif ont �t� ajout�s. Cette livraison est **non publi�e** : l�environnement Python n��tant pas disponible dans cette session, les tests et les scripts finaux doivent encore �tre ex�cut�s. Le test final 2026 reste gel�. Les d�cisions OD-05, OD-07, OD-08, OD-09 et OD-10 restent des portes m�tier avant activation.
