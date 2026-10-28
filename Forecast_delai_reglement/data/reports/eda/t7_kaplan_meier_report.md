# T7 - Kaplan-Meier

- Run : `f27c0b3b0503`
- Version : `T7-KAPLAN-MEIER-V1`
- Date : 2026-10-26T12:43:27.688019+00:00
- Duree : 4.1 s

## Volumetrie

- Lignes T6 lues : **7,737**
- Lignes eligibles : **7,411**
- Lignes de train developpement : **3,954**
- Paiements observes (train) : **3,758**
- Censures conservees (train) : **196**
- Lignes evaluees en developpement : **1,128**
- Paiements observes en developpement : **957**
- Lignes test 2026 exclues : **2,415**

## Quantiles

- P50 estimes : **1,128**
- P50 indisponibles : **0**

| source_p50 | n |
|---|---|
| CATEGORY | 174 |
| CLIENT | 950 |
| GLOBAL | 4 |

## Scores de developpement

Le test final 2026 n'est ni predit ni score ici. Les scores portent sur
les validations de selection et la calibration, sans reglage sur le test.

| partition_id | block | method | n_observed | n_evaluated | coverage_observed | mae_days | bias_days | mae_gain_vs_B3 |
|---|---|---|---|---|---|---|---|---|
| calibration|CAL|calibration | calibration | B1_GLOBAL_MEDIAN | 342 | 342 | 1 | 19.18 | 2.231 | -0.0794 |
| calibration|CAL|calibration | calibration | B3_CLIENT_MEDIAN | 342 | 342 | 1 | 17.77 | 0.2588 | 0 |
| calibration|CAL|calibration | calibration | KM_P50 | 342 | 342 | 1 | 17.68 | 0.193 | 0.005019 |
| selection|S1|validation | selection | B1_GLOBAL_MEDIAN | 331 | 331 | 1 | 17.6 | -0.6193 | -0.2155 |
| selection|S1|validation | selection | B3_CLIENT_MEDIAN | 331 | 331 | 1 | 14.48 | -3.637 | 0 |
| selection|S1|validation | selection | KM_P50 | 331 | 331 | 1 | 14.19 | -3.489 | 0.02023 |
| selection|S2|validation | selection | B1_GLOBAL_MEDIAN | 284 | 284 | 1 | 23.33 | -5.123 | -0.2007 |
| selection|S2|validation | selection | B3_CLIENT_MEDIAN | 284 | 284 | 1 | 19.43 | -8.917 | 0 |
| selection|S2|validation | selection | KM_P50 | 284 | 284 | 1 | 19.51 | -8.993 | -0.003714 |

## Controles

- Echecs : **0**

| check_id | status | detail |
|---|---|---|
| T7-01 | PASS | cibles eligibles invalides: 0 |
| T7-02 | PASS | lignes Forecast dans l'estimation: 0 |
| T7-03 | PASS | censures du train conservees: 196 (ajustements: 196) |
| T7-04 | PASS | blocs de prediction: ['calibration', 'selection']; blocs de score: ['calibration', 'selection'] |
| T7-05 | PASS | quantiles estimes hors support: 0; valeurs presentes sans statut estime: 0 |
| T7-06 | PASS | violations P10 <= P50 <= P90: 0 |
| T7-07 | PASS | violations de courbe (monotonie / a-risque): 0 |
| T7-08 | PASS | sources de repli invalides: 0; methodes incoherentes: 0 |
| T7-09 | PASS | scores produits uniquement sur le developpement: ['calibration', 'selection'] |
| T7-10 | PASS | lignes test presentes dans T6=2415, utilisees en prediction=0 |

## Limites

- Les quantiles non atteints restent vides avec un code de raison.
- Le repli est choisi sur le P50 (client -> categorie -> global), puis
  P10/P90 sont lus sur la meme courbe pour rester coherents.
- Les seuils de support sont provisoires et n'ont pas ete choisis sur le test.
- Le test 2026 reste gele ; aucun modele final n'est selectionne en T7.
- Cox et RSF ne sont pas implementes ici (T8/T9).
