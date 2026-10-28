# Prédiction du délai de règlement — Projet Opencell (BIOS Expertise Madagascar)

Module Data Science prédisant la **date de paiement attendue** des événements
`Forecast` à partir de l'historique des factures et règlements.

**Statut :** notebooks 10 à 15 implémentés et exécutés. Un modèle expérimental de médiane client est entraîné et exporté ; aucune publication en production n'est autorisée.

Voir [le bilan des notebooks 10–15](docs/NOTEBOOKS_10_15.md) pour les commandes, résultats et limites. Les sections T1–T9 ci-dessous décrivent les étapes historiques.

## Documents de référence

- `Guide_OpenCode_Module_Prediction_Paiement_Opencell.md` (guide de travail, §22 = tâche T1)
- `Specification_Module_Prediction_Date_Paiement_Opencell.docx` (spécification, étapes T1–T16)

## Structure

```text
analyses/Forecast_delai_reglement/
├── data/
│   ├── raw/                  # classeur source immuable (copie en lecture seule)
│   ├── t1/                   # copies tabulaires produites par l'audit T1
│   ├── t2/                   # tables canoniques produites par T2
│   ├── t3/                   # cibles de survie produites par T3
│   ├── t4/                   # prédictions de baselines et modèle de médianes
│   ├── t5/                   # protocole temporel gelé et affectations de partitions
│   ├── t6/                   # dictionnaire et jeux de features as-of
│   ├── t7/                   # courbes, quantiles et prédictions Kaplan-Meier
│   ├── t8/                   # coefficients, diagnostics et prédictions Cox
│   ├── t9/                   # forêts, arbres, importances et prédictions RSF
│   ├── interim/ processed/ outputs/
│   └── reports/eda/          # rapports Markdown + CSV + JSON de T1 à T9
├── notebooks/
│   ├── 01_audit_chargement.ipynb
│   ├── 02_nettoyage_factures.ipynb
│   ├── 03_jeu_survie.ipynb
│   ├── 04_baselines_eda.ipynb
│   ├── 05_validation_temporelle.ipynb
│   ├── 06_features.ipynb
│   ├── 07_kaplan_meier.ipynb
│   ├── 08_cox.ipynb
│   └── 09_rsf_challenger.ipynb
├── scripts/
│   ├── audit_revenue_workbook.py
│   ├── build_canonical_events.py
│   ├── build_survival_targets.py
│   ├── run_baselines_eda.py
│   ├── run_temporal_validation.py
│   ├── run_feature_engineering.py
│   ├── run_kaplan_meier.py
│   ├── run_cox.py
│   └── run_rsf.py
├── src/opencell_payment/     # config, io, normalize, grain, event_identity, targets, metrics, baselines, eda, temporal, features, survival_models, rsf
├── tests/                    # tests pytest sur données synthétiques
├── docs/decisions.md
├── pyproject.toml
├── requirements.txt
└── README.md
```

## Installation (Windows)

```bash
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
# environnement complet (dès que le réseau le permet) :
python -m pip install -e ".[dev]"
```

- Python testé : **3.12.7**, pandas 3.0.3, numpy 2.5.1, openpyxl 3.1.5, pytest 9.1.1.
- **Limite actuelle :** `pyarrow` n'a pas pu être installé (téléchargement interrompu
  plusieurs fois). Les copies de `data/t1/`, `data/t2/`, `data/t3/`, `data/t4/`,
  `data/t5/` et `data/t6/` sont donc écrites en **CSV** ; le code bascule
  automatiquement en **Parquet** dès que `pyarrow` est disponible.

## Commandes de reproduction (T1 à T9)

```bash
# 1. audit en lecture seule du classeur source (T1)
python scripts/audit_revenue_workbook.py --source data/raw/20260930_Revenue_f20261005_a20260930.xlsx

# 2. grain et identité d'événements (T2, lit la copie CSV T1)
python scripts/build_canonical_events.py --input-csv data/t1/Revenue_database.csv

# 3. cibles de survie (T3, durée + censure + exclusions motivées)
python scripts/build_survival_targets.py --input-csv data/t1/Revenue_database.csv --cutoff 2026-09

# 4. EDA et baselines exploratoires (T4, holdout non gelé)
python scripts/run_baselines_eda.py --cutoff 2026-09 --train-end 2025-12

# 5. validation temporelle gelée (T5 : sélection / calibration / test 2026)
python scripts/run_temporal_validation.py

# 6. features as-of, dictionnaire et anti-fuite (T6)
python scripts/run_feature_engineering.py

# 7. courbes et quantiles Kaplan-Meier, développement uniquement (T7)
python scripts/run_kaplan_meier.py

# 8. Cox pénalisé, diagnostics et comparaison aux baselines (T8)
python scripts/run_cox.py

# 9. challenger Random Survival Forest, développement uniquement (T9)
python scripts/run_rsf.py

# 10. tests (données synthétiques uniquement, aucun chemin personnel)
python -m pytest -q
```

Sorties T1 :

- `data/reports/eda/audit_report.md` — rapport d'audit complet ;
- `data/reports/eda/audit_t1_report.json` — rapport machine (empreinte SHA-256, intégrité) ;
- `data/reports/eda/*.csv` — schéma, fréquences, complétude, statuts, doublons, dates, comparaison ;
- `data/reports/eda/audit_t1_run.log` — journal d'exécution ;
- `data/t1/` — copies tabulaires des deux feuilles (CSV actuellement).

Sorties T2 :

- `data/reports/eda/t2_canonical_events_report.md` — rapport T2 complet ;
- `data/reports/eda/t2_canonical_events_report.json` — rapport machine ;
- `data/reports/eda/t2_*.csv` — grain, factures canoniques, événements, collisions, invariance, mapping ;
- `data/t2/` — tables canoniques (`canonical_invoices.csv`, `forecast_events.csv`, `event_row_mapping.csv`).

Sorties T3 :

- `data/reports/eda/t3_survival_targets_report.md` — rapport T3 complet ;
- `data/reports/eda/t3_survival_targets_report.json` — rapport machine ;
- `data/reports/eda/t3_*.csv` — synthèse des cibles, table complète, exclusions, sensibilité censure, validation ;
- `data/t3/` — tables (`survival_targets.csv`, `canonical_with_status.csv`).

Sorties T4 :

- `data/reports/eda/t4_baselines_eda_report.md` — rapport EDA + baselines complet ;
- `data/reports/eda/t4_baselines_eda_report.json` — rapport machine (protocole, contrôles, scores) ;
- `data/reports/eda/t4_*.csv` — distributions, profils clients pseudonymisés, exclusions, scores B0/B1/B2/B3, replis, sensibilité ;
- `data/reports/eda/t4_figures/t4_*.png` — six figures anonymisées ;
- `data/t4/` — `t4_baseline_predictions.csv`, `median_baselines.json`.

Sorties T5 :

- `data/reports/eda/t5_temporal_validation_report.md` — rapport du protocole gelé ;
- `data/reports/eda/t5_temporal_validation_report.json` — rapport machine (empreintes, support, contrôles) ;
- `data/reports/eda/t5_fold_support.csv`, `t5_main_support.csv`, `t5_validation_checks.csv` ;
- `data/t5/t5_protocol.json` — protocole et empreintes SHA-256 ;
- `data/t5/t5_partition_assignments.csv` — affectations par pli/partition avec cibles as-of ;
- `data/t5/t5_main_partition_membership.csv` — une affectation unique par facture.

Sorties T6 :

- `data/reports/eda/t6_feature_report.md` — rapport T6 complet ;
- `data/reports/eda/t6_feature_report.json` — rapport machine (contrôles, volumes, empreintes) ;
- `data/reports/eda/t6_feature_checks.csv` — dix contrôles de couverture/fuite/invariance ;
- `data/t6/t6_feature_dictionary.csv` — dictionnaire (features primaires et champs exclus) ;
- `data/t6/t6_features_by_partition.csv` — jeu consolidé avec `partition_id` ;
- `data/t6/partitions/*.csv` — un fichier par pli/partition T5 ;
- `data/t6/t6_history_features.csv` — features d'historique client par facture ;
- `data/t6/t6_feature_summary.json` — synthèse machine.

Sorties T7 :

- `data/reports/eda/t7_kaplan_meier_report.md` — rapport T7 complet ;
- `data/reports/eda/t7_kaplan_meier_report.json` — rapport machine ;
- `data/reports/eda/t7_checks.csv` — dix contrôles T7 ;
- `data/reports/eda/t7_figures/t7_*.png` — courbes et comparaisons ;
- `data/t7/` — courbes, quantiles et prédictions de développement.

Sorties T8 :

- `data/reports/eda/t8_cox_report.md` — rapport T8 complet ;
- `data/reports/eda/t8_cox_report.json` — rapport machine ;
- `data/reports/eda/t8_cox_checks.csv` — douze contrôles T8 ;
- `data/reports/eda/t8_figures/t8_*.png` — survie de base, coefficients, scores, PH, P50 vs réel ;
- `data/t8/` — coefficients, ajustements, diagnostics, tests PH, survie de base, quantiles, prédictions et scores.

Sorties T9 :

- `data/reports/eda/t9_rsf_report.md` — rapport T9 complet ;
- `data/reports/eda/t9_rsf_report.json` — rapport machine ;
- `data/reports/eda/t9_rsf_checks.csv` — treize contrôles T9 ;
- `data/reports/eda/t9_figures/t9_*.png` — scores, importances et P50 vs réel ;
- `data/t9/` — ajustements, arbres, importances, prédictions, scores et synthèse.

## Garanties T1 à T9

- classeur source **jamais modifié** (SHA-256 vérifié avant/après chaque exécution) ;
- **aucune ligne supprimée**, aucune colonne source modifiée ;
- **aucun modèle de survie ni sélection finale** exécuté en T4 ; seules des
  baselines de médianes sont ajustées ;
- **aucun paiement post-clôture** dans les labels (contrôle automatisé, TST-04) ;
- les métriques de date sont calculées **uniquement sur les paiements observés** ;
- les identifiants clients sont **pseudonymisés** (`CL-...`, SHA-256 tronqué) ;
- le holdout T4 est **exploratoire et non gelé** ; T5 fixe le protocole définitif ;
- T5 sépare **sélection 2015-2024 / calibration 2025 / test final 2026** et
  interdit toute facture répétée entre ces blocs ;
- les cibles de chaque partition sont **recalculées à sa clôture** : aucun
  paiement postérieur au train n'est révélé (`T5-05`) ;
- T6 calcule l'historique client **à la veille de chaque facture** et exclut la
  facture cible de son propre historique ;
- **aucun montant, devise, statut, `Date paid`, `Date payment expected`,
  `Collections`/`VATAR` ou dérivé de la cible** n'entre dans la matrice X ;
- les absences de features ne sont **pas imputées** en T6 ;
- le contrôle anti-fuite décale tous les paiements postérieurs au pivot et
  vérifie que les features passées restent identiques (T6-10) ;
- T7 conserve la censure dans les courbes Kaplan-Meier et n'extrapole aucun
  quantile au-delà du support observé ;
- T8 conserve la censure dans la vraisemblance partielle de Breslow et utilise
  une pénalisation ridge fixe, sans recherche de grille sur les validations ;
- les scores T7 et T8 portent **uniquement sur les paiements observés** ; les
  lignes censurées restent dans les ajustements mais hors MAE/biais ;
- aucun `client_id`, `code_prefix` redondant ou montant n'entre dans le Cox ;
- le RSF T9 est un **challenger local** sans `scikit-survival` : forêt de survie
  contrainte, feuilles de Nelson-Aalen, hyperparamètres fixés a priori et aucune
  recherche de grille sur les validations ;
- les censures du train sont conservées dans le RSF ; aucun quantile n'est
  extrapolé au-delà du support observé (P10/P50/P90 vides avec statut et raison) ;
- T9 ne prédit ni ne score le test final 2026 et ne sélectionne aucun modèle ;
- le test final 2026 est **gelé** pour la sélection et la calibration ;
- les données **ne sont pas déclarées prêtes** : la clé d'événement reste auditée
  (OD-07), les contradictions de paiement (avoirs, lettrage) restent à réconcilier
  à la source (OD-08, OD-09). La date de facturation Forecast est `Invoice date`
  (D-MET-04) ; `Due date`, vide, n'est pas utilisée.

## Résultats T2 (données réelles, run du 24/10/2026)

| Indicateur | Valeur |
|---|---:|
| Lignes historiques (Legacy/Pennylane Invoice) | 144 376 |
| Factures canoniques | 2 415 (2 384 OK, 31 en revue) |
| Lignes Forecast | 37 610 (34 518 OK, 3 092 identité incomplète) |
| Événements Forecast canoniques | 638 |
| Quasi-collisions (near-miss, non fusionnées) | 156 |
| Événements multi-scénarios **invariants** (BR-18) | 607 / 607 |

## Résultats T3 (données réelles, run du 24/10/2026)

| Indicateur | Valeur |
|---|---:|
| Clôture de référence | 2026-09 (30/09/2026) |
| Cibles construites | 2 415 |
| `CANDIDATE` (event=1, paiement observé) | 2 217 |
| `CENSORED` (event=0, suivi à la clôture) | 112 |
| `EXCLUDED_LABEL` (règlement antérieur à la facture) | 33 |
| `REVIEW` (Paid sans date, conflits d'identité) | 53 |
| Durée médiane des paiements observés | 60 jours (min 0, max 884 — BR-07) |
| Violations d'acceptation TST-04 / BR-03 | **0** |

## Résultats T4 (données réelles, run du 24/10/2026)

Holdout exploratoire `train_end=2025-12` → `cutoff=2026-09` (non gelé, T5 fera foi).

| Indicateur | Valeur |
|---|---:|
| Factures du train (paiements observés) | 2 015 |
| Factures de test (CANDIDATE + CENSORED) | 253 |
| Paiements de test observés | 144 (24 clients) |
| Taux de censure global | 4,8 % |
| Délai médian observé | 60 jours |
| B0 date théorique — MAE / biais | 12,74 j / −0,91 j |
| B1 médiane globale — MAE / biais | 17,58 j / +6,26 j |
| B2 médiane catégorie — MAE / biais | 15,41 j / +4,15 j |
| B3 médiane client — MAE / biais | 12,62 j / +4,99 j |
| Repli B3 : client / catégorie | 92,9 % / 7,1 % |
| Contrôles d'acceptation en échec | **0** |

B0 reste un **comparateur provisoire** (OD-02) ; aucun modèle n'est sélectionné
et B3 ne remplace pas B0 sur la seule base de ce holdout exploratoire.

## Résultats T5 (données réelles, run du 24/10/2026)

Protocole `T5-TEMPORAL-V1` : sélection 2015-2024 (plis S1/S2), calibration
2025, test final 2026-01-01 → 2026-09-30. Le test 2026 est gelé.

| Indicateur | Valeur |
|---|---:|
| Factures canoniques affectées | 2 415 |
| Lignes d'affectation (toutes partitions) | 7 737 |
| Sélection — factures / observés / censurés | 1 757 / 1 616 / 58 |
| Calibration 2025 — factures / observés / censurés | 405 / 342 / 60 |
| Test 2026 — factures / observés / censurés | 253 / 144 / 109 |
| Clients observés en test 2026 | 24 |
| Taux de censure du test 2026 | 43,1 % |
| Contrôles de séparation/fuite/support | **10 / 10 PASS** |
| Empreinte protocole | `81e7a3b9…f6ab29` |

Le protocole complet et les empreintes sont dans `data/t5/t5_protocol.json` ;
le détail des plis et contrôles est dans `data/reports/eda/t5_*`.

## Résultats T6 (données réelles, run du 24/10/2026)

Version `T6-FEATURES-V1`, run `a1b2358f57ec`, pivot anti-fuite `2024-12-31`.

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

Les montants et la devise sont exclus : la règle comptable du cash n'est pas
arbitrée (T14), et le tableau 9 de la spécification interdit les montants comme
prédicteurs de date. `Payment terms` reste un diagnostic historique, absent du
Forecast et donc hors matrice primaire.

## Résultats T7 (données réelles, run du 24/10/2026)

Version `T7-KAPLAN-MEIER-V1`, run `2bdeb63d7708`.

| Indicateur | Valeur |
|---|---:|
| Lignes de développement prédites | 1 128 |
| Paiements observés en développement | 957 |
| Lignes test 2026 exclues | 2 415 |
| Courbes Kaplan-Meier écrites | 3 732 |
| Quantiles de groupe écrits | 549 |
| P50 disponibles / indisponibles au niveau ligne | 1 128 / 0 |
| Repli P50 : client / catégorie / global | 950 / 174 / 4 |
| Contrôles T7 | **10 / 10 PASS** |
| MAE KM / B3 / B1 (développement consolidé) | 17,01 / 17,13 / 19,87 j |
| Biais KM (développement consolidé) | -3,81 j |

Le P50 Kaplan-Meier est proche de la médiane client B3 et ne la dépasse pas de
façon stable. Son apport principal est la distribution conditionnelle, les
quantiles et la gestion explicite de la censure.

## Résultats T8 (données réelles, run du 24/10/2026)

Version `T8-COX-PH-V1`, run `d534a73331d8`. Cox ridge `1,0`, sans `lifelines`.

| Indicateur | Valeur |
|---|---:|
| Lignes de train de développement | 3 954 |
| Paiements observés (train) / censurés (train) | 3 758 / 196 |
| Variables retenues (selon partition) | 34 à 39 |
| Coefficients écrits | 111 |
| Lignes de développement prédites | 1 128 |
| Paiements observés en développement | 957 |
| P50 Cox estimés / indisponibles | 1 128 / 0 |
| Contrôles T8 | **12 / 12 PASS** |
| MAE Cox / KM / B3 / B1 (développement consolidé) | 20,05 / 17,01 / 17,13 / 19,87 j |
| Biais Cox (développement consolidé) | -4,24 j |

| Partition évaluée | MAE Cox | MAE KM | MAE B3 | Biais Cox |
|---|---:|---:|---:|---:|
| Validation S1 | 18,38 j | 14,19 j | 14,48 j | -0,81 j |
| Validation S2 | 24,76 j | 19,51 j | 19,43 j | -16,57 j |
| Calibration 2025 | 17,76 j | 17,68 j | 17,77 j | +2,66 j |

Cox ne bat ni Kaplan-Meier ni B3. Les diagnostics signalent une colinéarité
résiduelle élevée, de nombreux écarts à l'hypothèse de proportionalité sur
l'historique client et une stabilité temporelle faible. T8 ne retient donc pas
Cox pour la suite ; il documente une référence pénalisée et ses limites.

## Résultats T9 (données réelles, run du 24/10/2026)

Version `T9-RSF-V1`, run `dec62dd986fe`. Forêt locale contrainte (50 arbres,
profondeur 9, feuilles de 20 observations, 5 variables tirées par nœud), sans
`scikit-survival`.

| Indicateur | Valeur |
|---|---:|
| Lignes de train de développement | 3 954 |
| Paiements observés (train) / censurés (train) | 3 758 / 196 |
| Forêts ajustées / arbres construits | 3 / 150 |
| Features de conception | 41 (23 groupes) |
| Lignes de développement prédites | 1 128 |
| Paiements observés en développement | 957 |
| P50 RSF estimés / indisponibles | 1 128 / 0 |
| Contrôles T9 | **13 / 13 PASS** |
| MAE RSF / KM / B3 / B1 / Cox (développement consolidé) | 16,92 / 17,01 / 17,13 / 19,87 / 20,05 j |
| Biais RSF (développement consolidé) | −6,28 j |
| Erreurs absolues ≤ 15 j (RSF) | 66,2 % |

| Partition évaluée | MAE RSF | MAE KM | MAE B3 | Biais RSF |
|---|---:|---:|---:|---:|
| Validation S1 | 14,11 j | 14,19 j | 14,48 j | −5,88 j |
| Validation S2 | 20,37 j | 19,51 j | 19,43 j | −11,41 j |
| Calibration 2025 | 16,76 j | 17,68 j | 17,77 j | −2,40 j |

Le RSF améliore légèrement KM et B3 en S1 et sur la calibration, mais se dégrade
en S2 : le gain consolidé (+0,57 % vs KM, +1,22 % vs B3) n'est pas stable et
reste inférieur au seuil de remplacement de 2 %. Son biais négatif consolidé est
aussi plus fort que celui de KM. T9 ne le retient donc pas comme modèle final ;
il reste un challenger documenté.

## Prochaine étape

Intervalles et calibration (T10) : mesurer la couverture empirique P10–P90,
la largeur des intervalles et leur calibration par profil/horizon sur les
partitions de développement. Le test 2026 reste gelé ; Cox T8 et RSF T9 ne sont
pas retenus comme modèle final à ce stade.

## T�ches restantes T10�T16

Les briques de finalisation sont pr�sentes : `intervals.py` et `run_interval_calibration.py` pour T10, `selector.py` pour l�arbitre T11/T12, `predict.py` pour le contrat Forecast T13, `cash.py` pour T14, `prospective.py` pour T15, ainsi que `scripts/finalize_remaining_tasks.py` et les documents de gouvernance T16. La publication reste bloqu�e tant que les m�triques ne sont pas recalcul�es dans un environnement Python et que les d�cisions m�tier ouvertes ne sont pas confirm�es.

## Protocole T15 — trois clôtures prospectives

Le protocole de suivi réel et son contrôleur en lecture seule sont disponibles ici :

- `docs/T15_PROTOCOL_CLOTURES_PROSPECTIVES.md`
- `scripts/validate_t15_prospective_closures.py`
- `data/t15/prospective_closures/REGISTER_SCHEMA.txt`

Les fichiers `data/t15/three_closures` sont des replays historiques et ne peuvent pas être utilisés comme preuves T15.

## Première clôture prospective préparée

La première clôture réelle est planifiée au **31/10/2026**. Le plan est dans `data/t15/prospective_closures/2026-10-31/plan.json`.

Le jour de l'arrêté, après avoir gelé l'extraction Power BI du jour, lancer :

```powershell
python scripts/prepare_first_prospective_closure.py --cutoff 2026-10-31 --execute
python scripts/validate_t15_prospective_closures.py --directory data/t15/prospective_closures
```

Avant le 31/10/2026, `--execute` est refusé par conception. Cette protection évite de présenter une simulation comme une clôture prospective réelle.


