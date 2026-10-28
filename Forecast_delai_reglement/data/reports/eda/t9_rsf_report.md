# T9 - Random Survival Forest challenger

- Run : `75b94da07022`
- Version : `T9-RSF-V1`
- Date : 2026-10-25T14:45:38.486533+00:00
- Duree : 50.8 s

## Volumetrie

- Lignes T6 lues : **7,737**
- Lignes eligibles : **7,411**
- Lignes de train developpement : **3,954**
- Paiements observes (train) : **3,758**
- Censures conservees (train) : **196**
- Lignes evaluees en developpement : **1,128**
- Paiements observes en developpement : **957**
- Lignes test 2026 exclues : **2,415**
- Arbres construits : **150**
- Features de conception : **41** (23 groupes)

## Ajustements

| fit_partition_id | n_observations | n_events | n_censored | n_trees_built | n_features | n_groups | mean_tree_depth | mean_tree_leaves | max_support_days | fit_seconds |
|---|---|---|---|---|---|---|---|---|---|---|
| calibration|CAL|train | 1674 | 1616 | 58 | 50 | 41 | 23 | 9 | 45.7 | 884 | 12.32 |
| selection|S1|train | 948 | 863 | 85 | 50 | 36 | 23 | 8.94 | 31.76 | 658 | 5.05 |
| selection|S2|train | 1332 | 1279 | 53 | 50 | 40 | 23 | 8.98 | 39.8 | 884 | 8.422 |

## Variables les plus utilisees

Les importances sont des **comptages de coupures**, pas des effets
causaux ni des hazard ratios. Elles servent uniquement a verifier que
la foret n'utilise pas de champ interdit.

| feature_group | n_splits |
|---|---|
| category_n_prior_observed | 343 |
| client_prior_last_delay | 340 |
| invoice_weekday | 331 |
| client_n_prior_open | 330 |
| project | 316 |
| invoice_month | 311 |
| invoice_month_index | 311 |
| client_prior_observed_ratio | 275 |
| client_tenure_days | 273 |
| client_n_prior_invoices | 271 |

## Scores de developpement

Le test final 2026 n'est ni predit ni score ici. Les scores portent sur
les validations de selection et la calibration. La reference Cox est
jointe depuis les sorties T8 lorsqu'elles existent.

| partition_id | block | method | n_observed | n_evaluated | coverage_observed | mae_days | medae_days | bias_days | share_within_15_days | mae_gain_vs_B3 | mae_gain_vs_KM | mae_gain_vs_COX |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| calibration|CAL|calibration | calibration | B1_GLOBAL_MEDIAN | 342 | 342 | 1 | 19.18 | 10 | 2.231 | 0.5673 | -0.0794 | -0.08485 | -0.07985 |
| calibration|CAL|calibration | calibration | B3_CLIENT_MEDIAN | 342 | 342 | 1 | 17.77 | 9.5 | 0.2588 | 0.617 | 0 | -0.005045 | -0.0004116 |
| calibration|CAL|calibration | calibration | COX_P50 | 342 | 342 | 1 | 17.76 | 10 | 2.661 | 0.5585 | 0.0004114 | -0.004631 | 0 |
| calibration|CAL|calibration | calibration | KM_P50 | 342 | 342 | 1 | 17.68 | 9 | 0.193 | 0.6199 | 0.005019 | 0 | 0.00461 |
| calibration|CAL|calibration | calibration | RSF_P50 | 342 | 342 | 1 | 16.76 | 9 | -2.401 | 0.6784 | 0.05653 | 0.05177 | 0.05614 |
| selection|S1|validation | selection | B1_GLOBAL_MEDIAN | 331 | 331 | 1 | 17.6 | 11 | -0.6193 | 0.5589 | -0.2155 | -0.2406 | 0.04208 |
| selection|S1|validation | selection | B3_CLIENT_MEDIAN | 331 | 331 | 1 | 14.48 | 8 | -3.637 | 0.6435 | 0 | -0.02065 | 0.2119 |
| selection|S1|validation | selection | COX_P50 | 331 | 331 | 1 | 18.38 | 11 | -0.8066 | 0.5982 | -0.2689 | -0.2951 | 0 |
| selection|S1|validation | selection | KM_P50 | 331 | 331 | 1 | 14.19 | 8 | -3.489 | 0.6556 | 0.02023 | 0 | 0.2278 |
| selection|S1|validation | selection | RSF_P50 | 331 | 331 | 1 | 14.11 | 8 | -5.879 | 0.6707 | 0.02545 | 0.005323 | 0.232 |
| selection|S2|validation | selection | B1_GLOBAL_MEDIAN | 284 | 284 | 1 | 23.33 | 13.5 | -5.123 | 0.5423 | -0.2007 | -0.1962 | 0.05746 |
| selection|S2|validation | selection | B3_CLIENT_MEDIAN | 284 | 284 | 1 | 19.43 | 10 | -8.917 | 0.6373 | 0 | 0.0037 | 0.215 |
| selection|S2|validation | selection | COX_P50 | 284 | 284 | 1 | 24.76 | 17 | -16.57 | 0.4542 | -0.2738 | -0.2691 | 0 |
| selection|S2|validation | selection | KM_P50 | 284 | 284 | 1 | 19.51 | 10 | -8.993 | 0.6338 | -0.003714 | 0 | 0.2121 |
| selection|S2|validation | selection | RSF_P50 | 284 | 284 | 1 | 20.37 | 9 | -11.41 | 0.6338 | -0.0481 | -0.04422 | 0.1772 |

## Controles

- Echecs : **0**

| check_id | status | detail |
|---|---|---|
| T9-01 | PASS | cibles eligibles invalides: 0 |
| T9-02 | PASS | lignes Forecast dans le RSF: 0 |
| T9-03 | PASS | arbres construits: 150/150; lignes de diagnostic: 150 |
| T9-04 | PASS | censures du train conservees: 196 (ajustements: 196) |
| T9-05 | PASS | blocs de prediction: ['calibration', 'selection']; blocs de score: ['calibration', 'selection'] |
| T9-06 | PASS | violations P10 <= P50 <= P90: 0 |
| T9-07 | PASS | valeurs P50 presentes sans statut estime: 0 |
| T9-08 | PASS | features interdites dans la conception: [] |
| T9-09 | PASS | lignes test T6=2415, utilisees en prediction/score=0 |
| T9-10 | PASS | support minimum (50 evenements) respecte: True |
| T9-11 | PASS | methodes RSF incoherentes: 0 |
| T9-12 | PASS | quantiles au-dela du support observe: 0 |
| T9-13 | PASS | predictions dupliquees par evenement/partition: 0 |

## Limites

- Le RSF est un **challenger local** : il ne remplace ni Kaplan-Meier ni
  les medianes et ne fait l'objet d'aucune selection finale en T9.
- Les hyperparametres sont fixes a priori (50 arbres, profondeur 9,
  feuilles de 20 observations) ; aucune grille n'est optimisee sur les
  validations ni sur le test.
- Les quantiles proviennent de la survie moyenne de l'ensemble ; ils
  restent conditionnels au support observe et ne sont pas extrapoles.
- L'importance par comptage de coupures est descriptive et biaisee vers
  les variables a forte cardinalite ; elle ne prouve pas un effet.
- L'as-of reste reconstruit depuis `Date paid` (OD-10) : un paiement
  enregistre avec retard peut apparaitre plus tot qu'il n'etait connu.
- Le test 2026 a deja ete observe par le holdout exploratoire T4 ; il
  reste gele pour la selection et la calibration.
- Aucun modele n'est publie ni active en T9 ; T11/T12 trancheront.
