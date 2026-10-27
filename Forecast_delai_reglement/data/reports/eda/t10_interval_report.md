# T10 - Intervalles P10-P90 et calibration

- Version : `T10-INTERVALS-V1`
- Run : `76f45354703e`
- Genere : 2026-10-26T06:08:00.160308+00:00
- Couverture nominale : 80%
- Zone publiee : 75% - 85%

## Volumetrie

- Lignes de developpement : 1128
- Paiements observes : 957
- Censures exclues de la couverture : 171
- Methodes : KM, COX, RSF
- Lignes test 2026 : 0

## Calibration

Les deltas sont ajustes sur les paiements observes du bloc selection (S1 + S2) par quantile conforme fini unilateral. Les bornes calibrees sont bornees par P50 pour garantir l'ordre P10 <= P50 <= P90.

| method | n_calibration | delta_low | delta_high | raw_coverage |
|---|---|---|---|---|
| COX | 605 | -4 | 14 | 0.7603 |
| KM | 615 | 2 | 3 | 0.7772 |
| RSF | 609 | -3 | -5 | 0.8522 |

## Couverture sur calibration 2025

| method | n_intervals | raw_coverage | cal_coverage | raw_width_median | cal_width_median | delta_low | delta_high |
|---|---|---|---|---|---|---|---|
| COX | 342 | 0.8041 | 0.769 | 80.5 | 90.5 | -4 | 14 |
| KM | 342 | 0.7427 | 0.7719 | 58 | 63 | 2 | 3 |
| RSF | 342 | 0.8275 | 0.7865 | 62 | 54 | -3 | -5 |

## Couverture par horizon

| method | segment | n_intervals | raw_coverage | cal_coverage | cal_width_median |
|---|---|---|---|---|---|
| COX | 0-30 | 25 | 0.88 | 0.88 | 106 |
| COX | 181-365 | 165 | 0.8303 | 0.7939 | 78 |
| COX | 31-90 | 60 | 0.7667 | 0.7667 | 109 |
| COX | 91-180 | 92 | 0.7609 | 0.6957 | 93 |
| KM | 0-30 | 25 | 0.72 | 0.72 | 62 |
| KM | 181-365 | 165 | 0.7879 | 0.8303 | 63 |
| KM | 31-90 | 60 | 0.6833 | 0.7167 | 63 |
| KM | 91-180 | 92 | 0.7065 | 0.7174 | 48 |
| RSF | 0-30 | 25 | 0.68 | 0.6 | 49 |
| RSF | 181-365 | 165 | 0.9515 | 0.903 | 54 |
| RSF | 31-90 | 60 | 0.7 | 0.65 | 60 |
| RSF | 91-180 | 92 | 0.7283 | 0.7174 | 53.5 |

## Controles

| check_id | status | detail |
|---|---|---|
| T10-01 | PASS | lignes test 2026 dans les entrees: 0 |
| T10-02 | PASS | portees de calibration: ['S1', 'S2', 'selection'] |
| T10-03 | PASS | methodes calibrees: ['COX', 'KM', 'RSF'] |
| T10-04 | PASS | parametres non finis: 0 |
| T10-05 | PASS | intervalles calibres non ordonnes: 0 |
| T10-06 | PASS | largeurs calibrees negatives: 0 |
| T10-07 | PASS | support brut et calibre identique sur chaque partition |
| T10-08 | PASS | observations de calibration: [('KM', 615, 615), ('COX', 605, 605), ('RSF', 609, 609)] |
| T10-09 | PASS | couvertures calibrees 2025: COX=0.769, KM=0.772, RSF=0.787 |

## Limites

- La couverture est calculee uniquement sur les paiements observes ; les censures sont exclues, ce qui peut biaiser la couverture si la censure est informative.
- La calibration est ajustee sur la selection et evaluee sur 2025 ; elle ne remplace pas une validation sur le test final 2026, qui reste gele.
- Cox utilise les quantiles P10/P90 produits en T8 et P50 de T9 ; KM et RSF utilisent les predictions T9.
- Les deltas signes peuvent reduire un intervalle trop large, sans descendre sous P50 ; aucune extrapolation n'est introduite.
- Aucun modele final n'est selectionne en T10.
