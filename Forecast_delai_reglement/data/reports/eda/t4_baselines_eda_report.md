# T4 — Rapport EDA et baselines

- **Run** : `b585ac45ae68`
- **Généré le** : 2026-10-25T14:36:26+00:00 (UTC)
- **Script** : `scripts/run_baselines_eda.py` v1.0.0 (package v0.1.0)
- **Entrée** : `C:\Environnement_python_data_science\Forecast_delai_reglement\data\t1\Revenue_database.csv` (t1_csv)
- **SHA-256 entrée** : `7baea79c27539d6babbc513e492756c608aede20914240be4dbde9155abe504d`
- **Entrée inchangée après traitement** : **True**
- **Protocole** : T4_exploratory_holdout (non gelé ; T5 fera foi)
- **Origine train** : `2025-12` -> **2025-12-31**
- **Clôture finale** : `2026-09` -> **2026-09-30**
- **Python** 3.12.7 · pandas 3.0.3
- **Durée totale** : 132.542 s
- **Modélisation exécutée** : **False**
- **Données déclarées prêtes** : **False**
- **Contrôles en échec** : **0** · avertissements : **0**

Commandes de reproduction :

```bash
python -m pip install -r requirements.txt
python scripts/run_baselines_eda.py --cutoff 2026-09 --train-end 2025-12
python -m pytest -q
```

## 1. Populations et support

Le train ne contient que les factures émises et réglées au plus tard à l'origine d'entraînement. Le test contient les factures émises strictement après cette origine ; seules les dates réellement observées servent aux métriques de délai.

| population | n |
|---|---|
| train (CANDIDATE observés) | 2015 |
| test (CANDIDATE + CENSORED) | 253 |
| test — dates observées | 144 |
| test — clients distincts observés | 24 |
| test — états hors score (REVIEW/EXCLUDED/OUT_OF_SCOPE) | 0 |

Support minimum indicatif (50 paiements / 10 clients) : **atteint**.

## 2. Distribution des délais observés

| n_labeled | n_observed | n_censored | censoring_rate | mean_days | median_days | std_days | p10_days | p25_days | p75_days | p90_days | min_days | max_days |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2329 | 2217 | 112 | 0.04809 | 66.61 | 60 | 47.7 | 28 | 45 | 72 | 105 | 0 | 884 |

| bucket | n | share |
|---|---|---|
| 0-15 | 54 | 0.02436 |
| 16-30 | 273 | 0.1231 |
| 31-60 | 812 | 0.3663 |
| 61-90 | 756 | 0.341 |
| 91-180 | 274 | 0.1236 |
| >180 | 48 | 0.02165 |

Figures : `t4_delay_histogram.png`, `t4_delay_buckets.png` (histogramme tronqué à 365 j pour l'affichage, sans plafonnement des données).

## 3. Délais et censure par catégorie

| revenue_category | n_invoices | n_observed | n_censored | censoring_rate | mean_days | median_days | std_days | p10_days | p25_days | p75_days | p90_days | min_days | max_days | reliable |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| License | 1920 | 1817 | 103 | 0.05365 | 65.37 | 60 | 40 | 28.6 | 47 | 72 | 100 | 0 | 458 | True |
| Services | 331 | 323 | 8 | 0.02417 | 78.62 | 62 | 70.56 | 31 | 47.5 | 87 | 129.8 | 4 | 884 | True |
| Other | 33 | 32 | 1 | 0.0303 | 29.25 | 18 | 30.12 | 9.2 | 15 | 30.5 | 59.4 | 8 | 160 | True |
| Facilities recharge | 31 | 31 | 0 | 0 | 39.42 | 36 | 23.83 | 11 | 22.5 | 52.5 | 65 | 4 | 105 | True |
| T&E recharge | 14 | 14 | 0 | 0 | 95.71 | 49 | 166.1 | 12.5 | 20 | 88.75 | 121.3 | 4 | 658 | True |

Figures : `t4_delay_by_category.png`, `t4_censoring_by_category.png`. Les groupes sous le seuil d'observation sont marqués `reliable = False`.

## 4. Effet des conditions de paiement

| payment_terms | n_invoices | n_observed | n_censored | censoring_rate | mean_days | median_days | std_days | p10_days | p25_days | p75_days | p90_days | min_days | max_days | reliable |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| MISSING | 1445 | 1445 | 0 | 0 | 68.9 | 60 | 52.21 | 29 | 45 | 73 | 113 | 0 | 884 | True |
| 60_days | 554 | 483 | 71 | 0.1282 | 67.45 | 62 | 34.85 | 28.2 | 57 | 72 | 101 | 5 | 330 | True |
| 30_days | 289 | 259 | 30 | 0.1038 | 53.96 | 50 | 41.65 | 21.8 | 28.5 | 64 | 89 | 5 | 458 | True |
| custom | 34 | 23 | 11 | 0.3235 | 51.26 | 54 | 27.16 | 28 | 32.5 | 56.5 | 61.2 | 9 | 143 | True |
| 45_days | 7 | 7 | 0 | 0 | 54 | 53 | 6.782 | 47.2 | 51 | 58 | 61 | 43 | 64 | False |

## 5. Tendance temporelle

| period | n_invoices | n_observed | n_censored | censoring_rate | mean_days | median_days | std_days | p10_days | p25_days | p75_days | p90_days | min_days | max_days |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2015Q1 | 4 | 4 | 0 | 0 | 56.75 | 39 | 52.14 | 21.4 | 29.5 | 66.25 | 106.3 | 16 | 133 |
| 2015Q2 | 7 | 7 | 0 | 0 | 73.57 | 42 | 88.11 | 34 | 38.5 | 46 | 138 | 31 | 273 |
| 2015Q3 | 3 | 3 | 0 | 0 | 20.67 | 18 | 8.327 | 14.8 | 16 | 24 | 27.6 | 14 | 30 |
| 2015Q4 | 3 | 3 | 0 | 0 | 33.33 | 34 | 4.041 | 30 | 31.5 | 35.5 | 36.4 | 29 | 37 |
| 2016Q1 | 4 | 4 | 0 | 0 | 23.75 | 28.5 | 16.58 | 7.8 | 19.5 | 32.75 | 35.9 | 0 | 38 |
| 2016Q2 | 6 | 6 | 0 | 0 | 200 | 115.5 | 225.2 | 90 | 97 | 131 | 394.5 | 84 | 658 |
| 2016Q3 | 6 | 6 | 0 | 0 | 58 | 48.5 | 23.13 | 39.5 | 44 | 71 | 86 | 35 | 95 |
| 2016Q4 | 18 | 18 | 0 | 0 | 43.33 | 33 | 22.92 | 27.6 | 31 | 50.25 | 68.1 | 22 | 113 |
| 2017Q1 | 11 | 11 | 0 | 0 | 97.45 | 86 | 72.84 | 31 | 35 | 120 | 216 | 28 | 239 |
| 2017Q2 | 8 | 8 | 0 | 0 | 98 | 65.5 | 61.34 | 51 | 60 | 143 | 183.2 | 30 | 193 |
| 2017Q3 | 5 | 5 | 0 | 0 | 58.6 | 66 | 24.06 | 32.2 | 40 | 80 | 80 | 27 | 80 |
| 2017Q4 | 23 | 23 | 0 | 0 | 60.78 | 46 | 45.53 | 28.4 | 39 | 66 | 115.8 | 16 | 226 |
| 2018Q1 | 18 | 18 | 0 | 0 | 95.78 | 85.5 | 52.21 | 46.9 | 57.25 | 123 | 155.3 | 30 | 241 |
| 2018Q2 | 14 | 14 | 0 | 0 | 65 | 55 | 44.61 | 21.9 | 28 | 95.75 | 117.8 | 12 | 159 |
| 2018Q3 | 15 | 15 | 0 | 0 | 49.47 | 41 | 40.99 | 6 | 15 | 63.5 | 113.6 | 4 | 129 |
| 2018Q4 | 17 | 17 | 0 | 0 | 41.59 | 32 | 21.35 | 24.2 | 30 | 47 | 81 | 12 | 84 |
| 2019Q1 | 6 | 6 | 0 | 0 | 70.5 | 73 | 27.3 | 42.5 | 64 | 83.5 | 96 | 24 | 105 |
| 2019Q2 | 12 | 12 | 0 | 0 | 85.5 | 80.5 | 36.63 | 49.9 | 58.75 | 116.5 | 127 | 30 | 146 |
| 2019Q3 | 4 | 4 | 0 | 0 | 72.25 | 71 | 33.14 | 43.8 | 60 | 83.25 | 101.7 | 33 | 114 |
| 2019Q4 | 17 | 17 | 0 | 0 | 73.71 | 62 | 77.27 | 24 | 31 | 62 | 119.2 | 19 | 333 |
| 2020Q1 | 16 | 16 | 0 | 0 | 142.5 | 94 | 97.93 | 29.5 | 81.5 | 249.8 | 281 | 25 | 288 |
| 2020Q2 | 16 | 16 | 0 | 0 | 109.6 | 65.5 | 95.95 | 42 | 60 | 110 | 229 | 26 | 379 |
| 2020Q3 | 22 | 22 | 0 | 0 | 124 | 73 | 187.6 | 32.2 | 61 | 73 | 224.3 | 27 | 884 |
| 2020Q4 | 69 | 69 | 0 | 0 | 78.48 | 69 | 33.92 | 41.6 | 59 | 97 | 135.4 | 29 | 176 |
| 2021Q1 | 49 | 49 | 0 | 0 | 75.45 | 61 | 47.83 | 36.6 | 58 | 74 | 122 | 22 | 305 |
| 2021Q2 | 59 | 59 | 0 | 0 | 72.9 | 63 | 36.69 | 45.4 | 59 | 77 | 104 | 25 | 285 |
| 2021Q3 | 65 | 65 | 0 | 0 | 58.06 | 58 | 27.22 | 33.4 | 37 | 61 | 71 | 12 | 168 |
| 2021Q4 | 95 | 95 | 0 | 0 | 64.98 | 59 | 65.22 | 21.4 | 43.5 | 63 | 75.6 | 4 | 432 |
| 2022Q1 | 78 | 78 | 0 | 0 | 56.78 | 60 | 23.93 | 29.7 | 36.5 | 65 | 77.2 | 6 | 144 |
| 2022Q2 | 77 | 77 | 0 | 0 | 57.01 | 59 | 27.57 | 30 | 34 | 65 | 78 | 4 | 182 |
| 2022Q3 | 82 | 82 | 0 | 0 | 63.8 | 60 | 37.27 | 30 | 44.5 | 65 | 94.5 | 11 | 246 |
| 2022Q4 | 119 | 119 | 0 | 0 | 73.98 | 62 | 39.48 | 28 | 56.5 | 93 | 125 | 7 | 194 |
| 2023Q1 | 97 | 97 | 0 | 0 | 66.32 | 63 | 29.46 | 33 | 54 | 71 | 107.2 | 17 | 216 |
| 2023Q2 | 90 | 90 | 0 | 0 | 61.83 | 60 | 24.31 | 30.8 | 55 | 67.75 | 89.2 | 18 | 169 |
| 2023Q3 | 91 | 91 | 0 | 0 | 66.33 | 62 | 26.35 | 31 | 58 | 73 | 96 | 26 | 188 |
| 2023Q4 | 106 | 106 | 0 | 0 | 58.59 | 60 | 40.32 | 25 | 33.25 | 72.75 | 86.5 | 13 | 392 |
| 2024Q1 | 78 | 78 | 0 | 0 | 80.08 | 65 | 58.5 | 31.7 | 60 | 84.75 | 112.4 | 20 | 361 |
| 2024Q2 | 87 | 87 | 0 | 0 | 67.71 | 60 | 41.34 | 31.6 | 43.5 | 73 | 119.2 | 11 | 270 |
| 2024Q3 | 92 | 92 | 0 | 0 | 65.64 | 63.5 | 35.55 | 24.1 | 53 | 76.25 | 98.4 | 6 | 213 |
| 2024Q4 | 85 | 85 | 0 | 0 | 68.46 | 61 | 56.07 | 28.4 | 45 | 76 | 109.6 | 5 | 458 |
| *… 7 lignes supplémentaires dans le CSV* |  |  |  |  |  |  |  |  |  |  |  |  |  |

Figure : `t4_delay_temporal.png`. Les périodes récentes peuvent être censurées.

## 6. Profils clients pseudonymisés

Aucun nom client n'est présent : les identifiants `CL-...` sont des hash tronqués. La dispersion intra-client est mesurée par l'IQR et la MAD.

| client_id | n_invoices | n_observed | n_censored | censoring_rate | mean_days | median_days | std_days | p10_days | p25_days | p75_days | p90_days | min_days | max_days | iqr_days | mad_days | share_duration_within_15_days | first_invoice_date | last_invoice_date | recency_days | reliable |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| CL-2E8C3CFA1E | 235 | 210 | 25 | 0.1064 | 63.89 | 61 | 20.63 | 46 | 60 | 66.75 | 86.1 | 5 | 170 | 6.75 | 3 | 0.02381 | 2020-03-03 | 2026-09-03 | 27 | True |
| CL-027D59970C | 202 | 200 | 2 | 0.009901 | 60.31 | 60 | 25.67 | 30 | 57 | 61 | 77.8 | 9 | 177 | 4 | 2 | 0.015 | 2020-10-01 | 2026-07-23 | 69 | True |
| CL-E9FD8071EE | 168 | 168 | 0 | 0 | 58.77 | 60 | 18.81 | 29 | 55 | 65 | 75 | 4 | 146 | 10 | 5 | 0.005952 | 2019-04-29 | 2026-04-02 | 181 | True |
| CL-DC4AF45B88 | 140 | 131 | 9 | 0.06429 | 44.38 | 29 | 41.03 | 15 | 20.5 | 51 | 104 | 6 | 285 | 30.5 | 11 | 0.1069 | 2020-11-01 | 2026-09-03 | 27 | True |
| CL-9412F1D0D8 | 141 | 129 | 12 | 0.08511 | 55.53 | 34 | 50.61 | 23 | 29 | 64 | 125 | 16 | 432 | 35 | 11 | 0 | 2021-06-30 | 2026-09-03 | 27 | True |
| CL-2CBBE3D5C8 | 121 | 112 | 9 | 0.07438 | 75.6 | 60 | 33.57 | 54.1 | 56.75 | 86 | 111.5 | 23 | 280 | 29.25 | 6 | 0 | 2020-11-18 | 2026-09-03 | 27 | True |
| CL-A9169A4881 | 113 | 108 | 5 | 0.04425 | 76.9 | 66 | 42.95 | 61 | 65 | 72.25 | 92.9 | 20 | 330 | 7.25 | 2 | 0 | 2021-11-25 | 2026-09-03 | 27 | True |
| CL-EF699E0DC5 | 83 | 78 | 5 | 0.06024 | 89.6 | 74.5 | 37.41 | 58 | 60 | 107.5 | 130.5 | 55 | 279 | 47.5 | 16.5 | 0 | 2020-10-01 | 2026-09-03 | 27 | True |
| CL-6065D9D333 | 72 | 68 | 4 | 0.05556 | 69.97 | 62 | 39.4 | 40.4 | 54.75 | 73.25 | 103.2 | 15 | 305 | 18.5 | 10 | 0.01471 | 2020-10-01 | 2026-09-02 | 28 | True |
| CL-6EFCBFB1F9 | 72 | 63 | 9 | 0.125 | 85.16 | 59 | 77.39 | 37.2 | 54.5 | 80 | 126.4 | 19 | 392 | 25.5 | 9 | 0 | 2022-10-31 | 2026-09-02 | 28 | True |
| CL-5D20C3BA51 | 70 | 63 | 7 | 0.1 | 76.79 | 71 | 51.01 | 56.2 | 63 | 73 | 89 | 7 | 421 | 10 | 3 | 0.01587 | 2020-12-15 | 2026-09-09 | 21 | True |
| CL-4213A31CA6 | 64 | 62 | 2 | 0.03125 | 73.31 | 50 | 64.9 | 29.1 | 41 | 89 | 140 | 17 | 458 | 48 | 19 | 0 | 2020-11-01 | 2026-09-03 | 27 | True |
| CL-5A925C7549 | 59 | 58 | 1 | 0.01695 | 31.66 | 24.5 | 22.34 | 10.4 | 16 | 39 | 64.3 | 4 | 105 | 23 | 11 | 0.2414 | 2022-01-31 | 2026-09-03 | 27 | True |
| CL-5633C9B8AF | 58 | 58 | 0 | 0 | 62.98 | 63 | 17.37 | 49.1 | 57 | 68.5 | 77.3 | 5 | 130 | 11.5 | 6 | 0.01724 | 2020-10-01 | 2025-07-02 | 455 | True |
| CL-4939387264 | 60 | 57 | 3 | 0.05 | 65.82 | 65 | 13.59 | 56.6 | 61 | 75 | 78 | 7 | 93 | 14 | 5 | 0.01754 | 2021-12-24 | 2026-09-02 | 28 | True |
| CL-0D73ACF078 | 50 | 50 | 0 | 0 | 35.6 | 32 | 13.34 | 22.9 | 28 | 40 | 45.2 | 10 | 83 | 12 | 6 | 0.02 | 2020-11-01 | 2024-12-02 | 667 | True |
| CL-C52D3A2FCE | 45 | 45 | 0 | 0 | 61.29 | 60 | 25.98 | 37.6 | 52 | 65 | 81 | 5 | 180 | 13 | 5 | 0.02222 | 2020-12-01 | 2026-01-05 | 268 | True |
| CL-44ABD1D1DB | 45 | 44 | 1 | 0.02222 | 88.84 | 60 | 125.7 | 57.3 | 58.75 | 66 | 110.1 | 55 | 884 | 7.25 | 2.5 | 0 | 2020-09-30 | 2026-07-30 | 62 | True |
| CL-76F02A0964 | 40 | 40 | 0 | 0 | 59.52 | 31.5 | 68.49 | 23.8 | 27 | 57 | 118.1 | 17 | 379 | 30 | 10 | 0 | 2019-10-01 | 2023-12-06 | 1029 | True |
| CL-E38A3D17DE | 34 | 29 | 5 | 0.1471 | 67.48 | 66 | 5.187 | 62 | 64 | 69 | 73.4 | 61 | 85 | 5 | 2 | 0 | 2024-09-24 | 2026-09-03 | 27 | True |
| *… 46 lignes supplémentaires dans le CSV* |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |

## 7. Taux d'exclusion et de revue

| dimension | value | target_state | n | share_within_value |
|---|---|---|---|---|
| ALL | ALL | CANDIDATE | 2217 | 0.918 |
| ALL | ALL | CENSORED | 112 | 0.04638 |
| ALL | ALL | REVIEW | 53 | 0.02195 |
| ALL | ALL | EXCLUDED_LABEL | 33 | 0.01366 |
| Source | Legacy | CANDIDATE | 1445 | 0.9482 |
| Source | Legacy | REVIEW | 46 | 0.03018 |
| Source | Legacy | EXCLUDED_LABEL | 33 | 0.02165 |
| Source | Pennylane | CANDIDATE | 772 | 0.8664 |
| Source | Pennylane | CENSORED | 112 | 0.1257 |
| Source | Pennylane | REVIEW | 7 | 0.007856 |
| payment_terms | 30_days | CANDIDATE | 259 | 0.884 |
| payment_terms | 30_days | CENSORED | 30 | 0.1024 |
| payment_terms | 30_days | REVIEW | 4 | 0.01365 |
| payment_terms | 45_days | CANDIDATE | 7 | 0.875 |
| payment_terms | 45_days | REVIEW | 1 | 0.125 |
| payment_terms | 60_days | CANDIDATE | 483 | 0.8687 |
| payment_terms | 60_days | CENSORED | 71 | 0.1277 |
| payment_terms | 60_days | REVIEW | 2 | 0.003597 |
| payment_terms | MISSING | CANDIDATE | 1445 | 0.9482 |
| payment_terms | MISSING | REVIEW | 46 | 0.03018 |
| payment_terms | MISSING | EXCLUDED_LABEL | 33 | 0.02165 |
| payment_terms | custom | CANDIDATE | 23 | 0.6765 |
| payment_terms | custom | CENSORED | 11 | 0.3235 |
| revenue_category | Facilities recharge | CANDIDATE | 31 | 1 |
| revenue_category | License | CANDIDATE | 1817 | 0.9237 |
| revenue_category | License | CENSORED | 103 | 0.05236 |
| revenue_category | License | REVIEW | 26 | 0.01322 |
| revenue_category | License | EXCLUDED_LABEL | 21 | 0.01068 |
| revenue_category | Other | CANDIDATE | 32 | 0.9412 |
| revenue_category | Other | REVIEW | 1 | 0.02941 |
| *… 8 lignes supplémentaires dans le CSV* |  |  |  |  |

Les états suivent T3 : `CANDIDATE`, `CENSORED`, `REVIEW`, `EXCLUDED_LABEL`, `OUT_OF_SCOPE`. Aucune ligne n'est supprimée.

## 8. Scores des baselines

B0 = date théorique source (comparateur, OD-02 ouvert) ; B1 = médiane globale ; B2 = médiane catégorie avec repli global ; B3 = médiane client avec repli catégorie puis global. Les métriques de date excluent les censures.

| method | population | n_evaluated | n_available_observed | coverage_observed | coverage_all | n_negative_delay | mae_gain_vs_B1 | n_gain_paired | n | mae_days | medae_days | rmse_days | bias_days | share_within_7_days | share_within_15_days | share_within_30_days | mean_actual_days | mean_predicted_days |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| B0_THEORETICAL_DATE | all_test_observed | 144 | 144 | 1 | 1 | 0 | 0.275 | 144 | 144 | 12.74 | 7 | 19.41 | -0.9097 | 0.5347 | 0.7431 | 0.8472 | 53.74 | 52.83 |
| B1_GLOBAL_MEDIAN | all_test_observed | 144 | 144 | 1 | 1 | 0 | 0 | 144 | 144 | 17.58 | 11.5 | 23.7 | 6.257 | 0.3889 | 0.5833 | 0.7014 | 53.74 | 60 |
| B2_CATEGORY_MEDIAN | all_test_observed | 144 | 144 | 1 | 1 | 0 | 0.1233 | 144 | 144 | 15.41 | 10 | 21.21 | 4.146 | 0.4306 | 0.6389 | 0.7569 | 53.74 | 57.89 |
| B3_CLIENT_MEDIAN | all_test_observed | 144 | 144 | 1 | 1 | 0 | 0.2819 | 144 | 144 | 12.62 | 9 | 17.64 | 4.99 | 0.4167 | 0.7153 | 0.875 | 53.74 | 58.73 |

### Comparaisons appariées

| method | population | n_evaluated | n | mae_days | medae_days | rmse_days | bias_days | share_within_7_days | share_within_15_days | share_within_30_days | mean_actual_days | mean_predicted_days |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| B0_THEORETICAL_DATE | paired_with_B0 | 144 | 144 | 12.74 | 7 | 19.41 | -0.9097 | 0.5347 | 0.7431 | 0.8472 | 53.74 | 52.83 |
| B1_GLOBAL_MEDIAN | paired_with_B0 | 144 | 144 | 17.58 | 11.5 | 23.7 | 6.257 | 0.3889 | 0.5833 | 0.7014 | 53.74 | 60 |
| B2_CATEGORY_MEDIAN | paired_with_B0 | 144 | 144 | 15.41 | 10 | 21.21 | 4.146 | 0.4306 | 0.6389 | 0.7569 | 53.74 | 57.89 |
| B3_CLIENT_MEDIAN | paired_with_B0 | 144 | 144 | 12.62 | 9 | 17.64 | 4.99 | 0.4167 | 0.7153 | 0.875 | 53.74 | 58.73 |
| B1_GLOBAL_MEDIAN | paired_median_methods | 144 | 144 | 17.58 | 11.5 | 23.7 | 6.257 | 0.3889 | 0.5833 | 0.7014 | 53.74 | 60 |
| B2_CATEGORY_MEDIAN | paired_median_methods | 144 | 144 | 15.41 | 10 | 21.21 | 4.146 | 0.4306 | 0.6389 | 0.7569 | 53.74 | 57.89 |
| B3_CLIENT_MEDIAN | paired_median_methods | 144 | 144 | 12.62 | 9 | 17.64 | 4.99 | 0.4167 | 0.7153 | 0.875 | 53.74 | 58.73 |

La comparaison avec B0 réduit fortement le support car la date théorique est souvent absente ; elle est rapportée séparément de la comparaison des médianes.

### Scores par catégorie

| segment | method | n_rows | n_observed | reliable | n | mae_days | medae_days | rmse_days | bias_days | share_within_7_days | share_within_15_days | share_within_30_days | mean_actual_days | mean_predicted_days |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| License | B0_THEORETICAL_DATE | 234 | 132 | True | 132 | 13.17 | 7 | 19.55 | -0.4318 | 0.5076 | 0.7273 | 0.8409 | 55.79 | 55.36 |
| License | B1_GLOBAL_MEDIAN | 234 | 132 | True | 132 | 15.44 | 10 | 21.16 | 4.212 | 0.4242 | 0.6288 | 0.75 | 55.79 | 60 |
| License | B2_CATEGORY_MEDIAN | 234 | 132 | True | 132 | 15.44 | 10 | 21.16 | 4.212 | 0.4242 | 0.6288 | 0.75 | 55.79 | 60 |
| License | B3_CLIENT_MEDIAN | 234 | 132 | True | 132 | 11.94 | 8 | 17.26 | 4.254 | 0.4545 | 0.7576 | 0.8788 | 55.79 | 60.04 |
| Other | B0_THEORETICAL_DATE | 9 | 8 | False | 8 | 1.75 | 1.5 | 2.598 | 0.25 | 1 | 1 | 1 | 14.75 | 15 |
| Other | B1_GLOBAL_MEDIAN | 9 | 8 | False | 8 | 45.25 | 45 | 45.32 | 45.25 | 0 | 0 | 0 | 14.75 | 60 |
| Other | B2_CATEGORY_MEDIAN | 9 | 8 | False | 8 | 6.25 | 6 | 6.764 | 6.25 | 0.75 | 1 | 1 | 14.75 | 21 |
| Other | B3_CLIENT_MEDIAN | 9 | 8 | False | 8 | 17.25 | 17 | 17.44 | 17.25 | 0 | 0.25 | 1 | 14.75 | 32 |
| Services | B0_THEORETICAL_DATE | 10 | 4 | False | 4 | 20.5 | 10 | 30.58 | -19 | 0.5 | 0.75 | 0.75 | 64.25 | 45.25 |
| Services | B1_GLOBAL_MEDIAN | 10 | 4 | False | 4 | 32.75 | 28.5 | 36.59 | -4.25 | 0 | 0.25 | 0.5 | 64.25 | 60 |
| Services | B2_CATEGORY_MEDIAN | 10 | 4 | False | 4 | 32.75 | 30.5 | 36.41 | -2.25 | 0 | 0.25 | 0.5 | 64.25 | 62 |
| Services | B3_CLIENT_MEDIAN | 10 | 4 | False | 4 | 25.75 | 30 | 27.64 | 4.75 | 0 | 0.25 | 0.5 | 64.25 | 69 |

## 9. Niveaux de repli et sensibilité du seuil client

| fallback_level | n | share |
|---|---|---|
| CLIENT | 235 | 0.9289 |
| CATEGORY | 18 | 0.07115 |

| min_client_history | n_train_observed | n_clients_eligible | n | mae_days | medae_days | rmse_days | bias_days | share_within_7_days | share_within_15_days | share_within_30_days | mean_actual_days | mean_predicted_days | coverage_observed | n_client | n_category | n_global | n_none |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2015 | 64 | 144 | 12.52 | 9 | 17.57 | 4.917 | 0.4167 | 0.7153 | 0.875 | 53.74 | 58.66 | 1 | 245 | 8 | 0 | 0 |
| 3 | 2015 | 55 | 144 | 12.53 | 9 | 17.62 | 4.903 | 0.4167 | 0.7153 | 0.875 | 53.74 | 58.65 | 1 | 244 | 9 | 0 | 0 |
| 5 | 2015 | 50 | 144 | 12.62 | 9 | 17.64 | 4.99 | 0.4167 | 0.7153 | 0.875 | 53.74 | 58.73 | 1 | 235 | 18 | 0 | 0 |
| 10 | 2015 | 38 | 144 | 12.67 | 9 | 17.67 | 4.938 | 0.4097 | 0.7153 | 0.875 | 53.74 | 58.68 | 1 | 233 | 20 | 0 | 0 |
| 20 | 2015 | 25 | 144 | 13.36 | 9 | 18.69 | 4.208 | 0.3819 | 0.7083 | 0.8681 | 53.74 | 57.95 | 1 | 218 | 35 | 0 | 0 |

Le seuil par défaut est **provisoire** : la table de sensibilité sert à documenter le compromis volume/coverage, pas à sélectionner le meilleur score sur le test.

## 10. Contrôles d'acceptation T4

| check | status | severity | detail |
|---|---|---|---|
| BR-03_no_forecast_in_targets | PASS | ERROR | 0 ligne(s) Forecast |
| temporal_split_strict | PASS | ERROR | max train=2025-12-02, train_end=2025-12-31, min test=2026-01-05 |
| train_uses_only_observed_payments | PASS | ERROR | 2015/2015 paiements observés |
| metrics_on_observed_test_only | PASS | ERROR | max n_evaluated=144 <= n_observed_test=144 |
| median_delays_non_negative | PASS | ERROR | 0 délai(s) médian négatif(s) |
| no_raw_client_name_column | PASS | ERROR | colonnes présentes: [] |
| client_pseudonymized | PASS | ERROR | 0 identifiant(s) client non pseudonymisé(s) |
| preliminary_support | PASS | WARNING | n_observed=144, clients=24 (seuils T4 indicatifs 50/10) |

## 11. Limites et questions ouvertes

- Le holdout T4 est exploratoire (train_end=2025-12, cutoff=2026-09) ; T5 doit geler le protocole temporel.
- Les médianes B1/B2/B3 ignorent la censure du train (les paiements non observés à l'origine sont exclus) : elles peuvent sous-estimer les délais. Kaplan-Meier sera évalué en T7.
- B0 dépend de Date payment expected, absente sur une large part de l'historique et de sémantique non confirmée (OD-02).
- Aucune métrique de cash mensuel n'est calculée ici : l'arbitrage du grain et des montants est reporté à T14.
- Aucun modèle de survie, aucun sélecteur et aucune prédiction Forecast ne sont produits en T4.
- Les attributs client/catégorie sont descriptifs et ne constituent pas la matrice de features de T6.

- OPEN_DECISION (OD-02): Date payment expected est-elle une date théorique existante, une échéance calculée ou une date déjà prédite ? B0 reste un comparateur provisoire.
- OPEN_DECISION (OD-08): comment identifier avec certitude un avoir appliqué à une facture (lettrage) ?
- OPEN_DECISION (OD-09): les paiements historiques représentent-ils le règlement intégral ?
- OPEN_DECISION: le seuil d'historique client (5 par défaut) doit être gelé en validation interne, pas choisi sur le test final.

> **Rappel** : T4 ne sélectionne aucun modèle final, ne produit aucune prédiction Forecast et ne déclare pas les données prêtes. Le protocole temporel doit être gelé en T5.
