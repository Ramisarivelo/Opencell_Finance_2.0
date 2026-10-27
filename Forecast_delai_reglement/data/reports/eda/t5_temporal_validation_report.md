# T5 — Validation temporelle

- Run : `fb8add5599f0`
- Généré : 2026-10-26T12:42:55.331774+00:00
- Protocole : `T5-TEMPORAL-V1`
- Empreinte protocole : `81e7a3b99dd927d5f206ca3882be17abc175db61f46ef6d9464f2d9808f6ab29`
- Empreinte partitions principales : `9484d62d9c3c7efab2e21b7e8941183c6bb9fe26ded1251f1bd6a466eb5dca41`
- Empreinte affectations : `651ac92671c80234b64c52044e0520353e470e8a3a0e44d5fe01750021083a65`
- Modélisation exécutée : **non**
- Données déclarées prêtes : **non**

## Blocs principaux

Chaque facture canonique est affectée à un seul bloc. Les cibles sont
recalculées à la clôture du bloc ; aucun paiement postérieur à cette
clôture n'entre dans le train.

| block | fold_id | role | start_date | end_date | cutoff_date | n_invoices | n_candidate | n_censored | n_review | n_excluded_label | n_out_of_scope | n_model_eligible | n_clients | n_clients_observed | observed_ratio | median_duration_days | max_duration_days |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| selection |  |  | 2015-01-01 00:00:00 | 2024-12-31 00:00:00 | 2024-12-31 00:00:00 | 1757 | 1616 | 58 | 50 | 33 | 0 | 1674 | 61 | 61 | 0.9654 | 60 | 884 |
| calibration |  |  | 2025-01-01 00:00:00 | 2025-12-31 00:00:00 | 2025-12-31 00:00:00 | 405 | 342 | 60 | 3 | 0 | 0 | 402 | 27 | 27 | 0.8507 | 60 | 195 |
| test |  |  | 2026-01-01 00:00:00 | 2026-09-30 00:00:00 | 2026-09-30 00:00:00 | 253 | 144 | 109 | 0 | 0 | 0 | 253 | 26 | 24 | 0.5692 | 57 | 126 |

## Plis et partitions

Le bloc de sélection contient deux plis internes. La calibration et le
test final sont des blocs séparés et ne servent jamais à sélectionner
une méthode ou un seuil.

| block | fold_id | role | start_date | end_date | cutoff_date | n_invoices | n_candidate | n_censored | n_review | n_excluded_label | n_out_of_scope | n_model_eligible | n_clients | n_clients_observed | observed_ratio | median_duration_days | max_duration_days |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| selection | S1 | train | 2015-01-01 00:00:00 | 2022-12-31 00:00:00 | 2022-12-31 00:00:00 | 994 | 863 | 85 | 15 | 31 | 0 | 948 | 53 | 52 | 0.9103 | 60 | 658 |
| selection | S1 | validation | 2023-01-01 00:00:00 | 2023-12-31 00:00:00 | 2023-12-31 00:00:00 | 409 | 331 | 53 | 25 | 0 | 0 | 384 | 28 | 26 | 0.862 | 60 | 216 |
| selection | S2 | train | 2015-01-01 00:00:00 | 2023-12-31 00:00:00 | 2023-12-31 00:00:00 | 1403 | 1279 | 53 | 40 | 31 | 0 | 1332 | 53 | 53 | 0.9602 | 60 | 884 |
| selection | S2 | validation | 2024-01-01 00:00:00 | 2024-12-31 00:00:00 | 2024-12-31 00:00:00 | 354 | 284 | 58 | 10 | 2 | 0 | 342 | 32 | 30 | 0.8304 | 61 | 361 |
| calibration | CAL | train | 2015-01-01 00:00:00 | 2024-12-31 00:00:00 | 2024-12-31 00:00:00 | 1757 | 1616 | 58 | 50 | 33 | 0 | 1674 | 61 | 61 | 0.9654 | 60 | 884 |
| calibration | CAL | calibration | 2025-01-01 00:00:00 | 2025-12-31 00:00:00 | 2025-12-31 00:00:00 | 405 | 342 | 60 | 3 | 0 | 0 | 402 | 27 | 27 | 0.8507 | 60 | 195 |
| test | TEST | train | 2015-01-01 00:00:00 | 2025-12-31 00:00:00 | 2025-12-31 00:00:00 | 2162 | 2015 | 61 | 53 | 33 | 0 | 2076 | 64 | 64 | 0.9706 | 60 | 884 |
| test | TEST | test | 2026-01-01 00:00:00 | 2026-09-30 00:00:00 | 2026-09-30 00:00:00 | 253 | 144 | 109 | 0 | 0 | 0 | 253 | 26 | 24 | 0.5692 | 57 | 126 |

## Contrôles

| check_id | status | detail | expected | observed |
|---|---|---|---|---|
| T5-01 | PASS | blocs principaux disjoints (aucune facture répétée) | 0 | 0 |
| T5-02 | PASS | ordre strict sélection < calibration < test | selection_end < calibration_start et calibration_end < test_start | 2024-12-31 < 2025-01-01; 2025-12-31 < 2026-01-01 |
| T5-03 | PASS | train et évaluation disjoints dans chaque pli/bloc | 0 | 0 |
| T5-04 | PASS | aucune facture d'évaluation datée au plus tard à la fin du train | 0 | 0 |
| T5-05 | PASS | aucun paiement postérieur à la clôture du train dans event=1 | 0 | 0 |
| T5-06 | PASS | durée de suivi jamais supérieure à la fenêtre de la partition | 0 | 0 |
| T5-07 | PASS | entrée limitée aux sources historiques Legacy/Pennylane | ["Legacy", "Pennylane"] | [] |
| T5-08 | PASS | support minimal des paiements observés dans chaque train | 50 | 863 |
| T5-09 | PASS | support minimal des paiements/clients observés dans chaque évaluation | >= 20 paiements et >= 5 clients | min paiements=144, min clients=24 |
| T5-10 | PASS | les trois blocs principaux sont peuplés | ["calibration", "selection", "test"] | ["calibration", "selection", "test"] |

## Lecture

- `T5-01` et `T5-03` garantissent qu'aucune facture n'est réutilisée
  entre les blocs principaux ni entre train et évaluation d'un même pli.
- `T5-05` garantit qu'aucun paiement postérieur à la clôture du train
  n'est révélé dans un label `event=1`.
- `T5-08`/`T5-09` vérifient le support minimal ; un échec doit être
  traité comme un manque de données, pas contourné.
- Le test final 2026 est gelé pour T5 et les étapes suivantes. Les
  scores exploratoires T4 ne doivent pas être réutilisés pour choisir
  un modèle.

## Limites

- Les snapshots historiques exacts ne sont pas disponibles : les cibles
  sont recalculées depuis `Date paid` et recensurées à chaque clôture
  (OD-10).
- Le test final 2026 a déjà été observé par le holdout exploratoire T4
  (baselines uniquement) ; aucun modèle de survie ni seuil n'a été
  sélectionné sur ce holdout.
- Aucun modèle, seuil ou intervalle n'est produit en T5.

## Commande

```bash
python scripts/run_temporal_validation.py
```
