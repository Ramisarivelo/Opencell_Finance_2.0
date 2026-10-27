# T8 - Cox penalise

- Run : `6c265eda682a`
- Version : `T8-COX-PH-V1`
- Date : 2026-10-26T12:43:48.233873+00:00
- Duree : 4.0 s

## Volumetrie

- Lignes T6 lues : **7,737**
- Lignes eligibles : **7,411**
- Lignes de train developpement : **3,954**
- Paiements observes (train) : **3,758**
- Censures conservees (train) : **196**
- Lignes evaluees en developpement : **1,128**
- Paiements observes en developpement : **957**
- Lignes test 2026 exclues : **2,415**
- Features de conception : **39**

## Ajustements et convergence

| fit_partition_id | n_observations | n_events | n_censored | n_features | converged | n_iterations | gradient_norm | log_likelihood | condition_number |
|---|---|---|---|---|---|---|---|---|---|
| calibration|CAL|train | 1674 | 1616 | 58 | 39 | True | 6 | 5.475e-10 | -1.028e+04 | 4829 |
| selection|S1|train | 948 | 863 | 85 | 34 | True | 5 | 4.955e-05 | -4995 | 2078 |
| selection|S2|train | 1332 | 1279 | 53 | 38 | True | 6 | 4.07e-08 | -7849 | 3725 |

## Diagnostics

Le diagnostic PH est une **correlation de Schoenfeld avec le temps**
(approximation), avec seuil de Bonferroni. Il signale une hypothese a
examiner, pas une validation definitive.

| fit_partition_id | max_abs_feature_correlation | n_high_correlations | n_ph_flagged | ph_min_p_value | stability_max_abs_relative_change | stability_sign_agreement | influential_max_abs_standardized_dfbeta | influential_count_above_1 |
|---|---|---|---|---|---|---|---|---|
| calibration|CAL|train | 0.9949 | 2 | 10 | 8.811e-13 | 1 | 0.4737 | 0.3016 | 0 |
| selection|S1|train | 0.9886 | 2 | 7 | 1.549e-06 | 1 | 0.6562 | 0.3916 | 0 |
| selection|S2|train | 0.9938 | 2 | 8 | 5.888e-09 | 1 | 0.2703 | 0.3863 | 0 |

## Scores de developpement

Le test final 2026 n'est ni predit ni score ici. Les scores portent sur
les validations de selection et la calibration, sans reglage sur le test.

| partition_id | block | method | n_observed | n_evaluated | coverage_observed | mae_days | medae_days | bias_days | share_within_15_days | mae_gain_vs_B3 | mae_gain_vs_KM |
|---|---|---|---|---|---|---|---|---|---|---|---|
| calibration|CAL|calibration | calibration | B1_GLOBAL_MEDIAN | 342 | 342 | 1 | 19.18 | 10 | 2.231 | 0.5673 | -0.0794 | -0.08485 |
| calibration|CAL|calibration | calibration | B3_CLIENT_MEDIAN | 342 | 342 | 1 | 17.77 | 9.5 | 0.2588 | 0.617 | 0 | -0.005045 |
| calibration|CAL|calibration | calibration | COX_P50 | 342 | 342 | 1 | 17.76 | 10 | 2.661 | 0.5585 | 0.0004114 | -0.004631 |
| calibration|CAL|calibration | calibration | KM_P50 | 342 | 342 | 1 | 17.68 | 9 | 0.193 | 0.6199 | 0.005019 | 0 |
| selection|S1|validation | selection | B1_GLOBAL_MEDIAN | 331 | 331 | 1 | 17.6 | 11 | -0.6193 | 0.5589 | -0.2155 | -0.2406 |
| selection|S1|validation | selection | B3_CLIENT_MEDIAN | 331 | 331 | 1 | 14.48 | 8 | -3.637 | 0.6435 | 0 | -0.02065 |
| selection|S1|validation | selection | COX_P50 | 331 | 331 | 1 | 18.38 | 11 | -0.8066 | 0.5982 | -0.2689 | -0.2951 |
| selection|S1|validation | selection | KM_P50 | 331 | 331 | 1 | 14.19 | 8 | -3.489 | 0.6556 | 0.02023 | 0 |
| selection|S2|validation | selection | B1_GLOBAL_MEDIAN | 284 | 284 | 1 | 23.33 | 13.5 | -5.123 | 0.5423 | -0.2007 | -0.1962 |
| selection|S2|validation | selection | B3_CLIENT_MEDIAN | 284 | 284 | 1 | 19.43 | 10 | -8.917 | 0.6373 | 0 | 0.0037 |
| selection|S2|validation | selection | COX_P50 | 284 | 284 | 1 | 24.76 | 17 | -16.57 | 0.4542 | -0.2738 | -0.2691 |
| selection|S2|validation | selection | KM_P50 | 284 | 284 | 1 | 19.51 | 10 | -8.993 | 0.6338 | -0.003714 | 0 |

## Controles

- Echecs : **0**

| check_id | status | detail |
|---|---|---|
| T8-01 | PASS | cibles eligibles invalides: 0 |
| T8-02 | PASS | lignes Forecast dans le Cox: 0 |
| T8-03 | PASS | ajustements convergés: 3/3 |
| T8-04 | PASS | censures du train conservees: 196 (ajustements: 196) |
| T8-05 | PASS | blocs de prediction: ['calibration', 'selection']; blocs de score: ['calibration', 'selection'] |
| T8-06 | PASS | violations P10 <= P50 <= P90: 0 |
| T8-07 | PASS | valeurs P50 presentes sans statut estime: 0 |
| T8-08 | PASS | diagnostics PH: True; stabilite calculee: True |
| T8-09 | PASS | features interdites dans la conception: [] |
| T8-10 | PASS | lignes test T6=2415, utilisees en prediction/score=0 |
| T8-11 | PASS | support minimum (50 evenements) respecte: True |
| T8-12 | PASS | methodes Cox incoherentes: 0 |

## Limites

- Le Cox est un modele **poolé** : les indicatrices client sont exclues ;
  le comportement individuel passe par les features d'historique T6.
- `revenue_sub_category` est exclue (tres incomplète) ; ce choix est
  documente et pourra être revise avec une regle metier.
- Les valeurs manquantes numeriques sont imputees par la mediane du train
  et standardisees ; les modalites rares sont regroupees dans `OTHER`.
- Les hazard ratios ne sont **jamais** convertis directement en jours.
- La penalite et les seuils sont fixes avant lecture du test 2026 et ne
  constituent pas une selection finale (T11/T12).
- Le diagnostic PH est approche et ne remplace pas une etude de residuals
  complete ; une violation signale un risque, pas une preuve d'invalidite.
- Cox, Kaplan-Meier et medianes ne sont pas departages ici : aucun modele
  n'est publie ni active en T8.
