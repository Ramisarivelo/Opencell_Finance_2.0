# T1 — Rapport d'audit de chargement du classeur Revenue

- **Run** : `bfa763f69e4c`
- **Généré le** : 2026-10-26T12:42:27+00:00 (UTC)
- **Script** : `scripts/audit_revenue_workbook.py` v1.0.0 (package v0.1.0)
- **Source** : `20260930_Revenue_f20261005_a20260930.xlsx`
- **SHA-256** : `e577d3c5fc6c06249ab983fd68a09c51b138dd327f38a3e0b00f6b2147c28938`
- **Taille** : 72567276 octets
- **Intégrité source inchangée après lecture** : **True**
- **Python** 3.13.14 · pandas 2.3.3 · openpyxl 3.1.5
- **Durée totale** : 92.516 s
- **Modélisation exécutée** : **False**
- **Données déclarées prêtes pour le modèle** : **False**

Commandes de reproduction :

```bash
python -m pip install -r requirements.txt  # ou : python -m pip install pandas numpy openpyxl pytest
python scripts/audit_revenue_workbook.py --source data/raw/20260930_Revenue_f20261005_a20260930.xlsx
python -m pytest -q
```

## 1. Dimensions et colonnes des feuilles

### Revenue_database

- lignes : **227054** · colonnes : **44** · mémoire : 246.546 Mo
- dtypes : {"float64": 18, "object": 17, "datetime64[ns]": 9}

### Query1

- lignes : **227054** · colonnes : **47** · mémoire : 285.452 Mo
- dtypes : {"float64": 26, "object": 20, "int64": 1}

Détail des colonnes (schéma) :

| sheet | column | dtype | n_rows | n_missing | pct_missing | n_distinct | top_values |
|---|---|---|---|---|---|---|---|
| Revenue_database | End customer | object | 227054 | 3292 | 1.4499 | 81 | Alpiq (21674) | Engie (16586) | La Poste (13486) |
| Revenue_database | Billable customer | object | 227054 | 0 | 0.0 | 85 | Alpiq (19666) | Engie (17396) | Ingenico (13262) |
| Revenue_database | Short code | object | 227054 | 3292 | 1.4499 | 138 | SUALQ (20866) | SUENG (16044) | SUING (12408) |
| Revenue_database | Long code | object | 227054 | 3292 | 1.4499 | 185 | SUALQ-FR-B2C (17116) | SULAP-FR-BSC (11884) | SUING-FR-AND (9166) |
| Revenue_database | Project | object | 227054 | 31298 | 13.7844 | 76 | XXX (39426) | BSCC (12320) | Retail B2C FR (12308) |
| Revenue_database | TransType | object | 227054 | 3292 | 1.4499 | 4 | Invoice (144376) | Forecast (38056) | Accrual (31214) |
| Revenue_database | Invoice ID | object | 227054 | 3366 | 1.4825 | 3178 | 01/12/2026 (2954) | 01/12/2027 (2914) | 01/11/2027 (2758) |
| Revenue_database | VAT rate | float64 | 227054 | 3292 | 1.4499 | 2 | 0.2 (200668) | 0.0 (23094) |
| Revenue_database | Invoice Line ID | float64 | 227054 | 161332 | 71.0545 | 1009 | 2050197262.0 (198) | 2049615003.0 (198) | 27147376377856.0 (156) |
| Revenue_database | Source | object | 227054 | 3292 | 1.4499 | 3 | Legacy (118928) | Pennylane (67224) | Forecast (37610) |
| Revenue_database | Period | datetime64[ns] | 227054 | 0 | 0.0 | 226 | 2025-10-31 (2476) | 2026-06-30 (2453) | 2026-05-31 (2451) |
| Revenue_database | Revenue category | object | 227054 | 3292 | 1.4499 | 5 | License (180566) | Services (35396) | T&E recharge (3428) |
| Revenue_database | Revenue sub-category | object | 227054 | 87870 | 38.7 | 421 | Advanced Support (30156) | License Entreprise (19212) | License Enterprise (12552) |
| Revenue_database | Invoice date | datetime64[ns] | 227054 | 3292 | 1.4499 | 702 | 2027-12-01 (2966) | 2026-12-01 (2954) | 2027-11-01 (2810) |
| Revenue_database | Accrual date | datetime64[ns] | 227054 | 3292 | 1.4499 | 486 | 2025-12-01 (3316) | 2025-01-01 (3302) | 2024-12-01 (3008) |
| Revenue_database | Period start date | datetime64[ns] | 227054 | 3292 | 1.4499 | 443 | 2025-12-01 (3316) | 2025-01-01 (3302) | 2026-12-01 (3030) |
| Revenue_database | Period end date | datetime64[ns] | 227054 | 3292 | 1.4499 | 413 | 2025-12-31 (4022) | 2025-11-30 (3496) | 2026-12-31 (3336) |
| Revenue_database | Duration | float64 | 227054 | 3292 | 1.4499 | 20 | 1.0 (187526) | 0.0 (16290) | 12.0 (13246) |
| Revenue_database | Payment terms | object | 227054 | 161332 | 71.0545 | 4 | 60_days (40694) | 30_days (21830) | custom (2412) |
| Revenue_database | Due date | datetime64[ns] | 227054 | 161332 | 71.0545 | 285 | 2026-01-03 (1408) | 2026-03-06 (1356) | 2026-01-31 (1300) |
| Revenue_database | Payment status | object | 227054 | 3292 | 1.4499 | 4 | Paid (118566) | True (58500) | Unpaid (39474) |
| Revenue_database | Date paid | datetime64[ns] | 227054 | 58228 | 25.645 | 1199 | 2025-12-19 (1352) | 2026-04-28 (1040) | 2021-04-26 (1036) |
| Revenue_database | Date payment expected | datetime64[ns] | 227054 | 122220 | 53.8286 | 476 | 2026-01-31 (1664) | 2026-01-03 (1408) | 2026-03-06 (1304) |
| Revenue_database | Bad debt status | float64 | 227054 | 69014 | 30.3954 | 2 | 0.0 (157678) | 1.0 (362) |
| Revenue_database | Bad debt transfer date | datetime64[ns] | 227054 | 226692 | 99.8406 | 1 | 2017-04-27 (362) |
| Revenue_database | Currency | object | 227054 | 3292 | 1.4499 | 1 | EUR (223762) |
| Revenue_database | Base Amount Ex VAT | float64 | 227054 | 3292 | 1.4499 | 717 | 5000.0 (24514) | 2500.0 (10294) | 10000.0 (9270) |
| Revenue_database | Amount Inc VAT | float64 | 227054 | 3292 | 1.4499 | 746 | 6000.0 (23438) | 3000.0 (11230) | 12000.0 (9296) |
| Revenue_database | Amount VAT | float64 | 227054 | 3292 | 1.4499 | 593 | 1000.0 (23542) | 0.0 (23094) | 500.0 (9878) |
| Revenue_database | Deal status | object | 227054 | 0 | 0.0 | 3 | Backlog (223904) | Open (2390) | Closed (760) |
| Revenue_database | Sales status | object | 227054 | 0 | 0.0 | 5 | Carry-over (208204) | Not categorized (11080) | Upsell (4098) |
| Revenue_database | MRR | float64 | 227054 | 3292 | 1.4499 | 287 | 0.0 (211894) | 5000.0 (1234) | 2500.0 (584) |
| Revenue_database | Revenue ITD | float64 | 227054 | 3292 | 1.4499 | 2341 | 0.0 (101408) | 5000.0 (13148) | 2500.0 (5542) |
| Revenue_database | Deferred subscription | float64 | 227054 | 3292 | 1.4499 | 1662 | 0.0 (218596) | -52100.0 (56) | -5000.0 (22) |
| Revenue_database | Revenue MTD | float64 | 227054 | 3292 | 1.4499 | 1290 | 0.0 (210645) | 5000.0 (932) | 2500.0 (396) |
| Revenue_database | AccruedRev incl VAT | float64 | 227054 | 187294 | 82.4887 | 134 | 0.0 (38734) | 6230.4 (140) | 3600.0 (82) |
| Revenue_database | Accrued excl VAT | float64 | 227054 | 188250 | 82.9098 | 4 | 0.0 (38730) | 6750.0 (36) | -1558.0 (36) |
| Revenue_database | BillingVAT | float64 | 227054 | 3292 | 1.4499 | 746 | 0.0 (215347) | 6000.0 (902) | 3000.0 (432) |
| Revenue_database | Collections | float64 | 227054 | 3292 | 1.4499 | 731 | 0.0 (215485) | 6000.0 (890) | 3000.0 (432) |
| Revenue_database | VATAR_Booked | float64 | 227054 | 3292 | 1.4499 | 593 | 0.0 (216181) | 1000.0 (906) | 500.0 (380) |
| Revenue_database | VATAR_Due | float64 | 227054 | 3292 | 1.4499 | 579 | 0.0 (216315) | 1000.0 (894) | 500.0 (380) |
| Revenue_database | VAT_Accrued | float64 | 227054 | 187232 | 82.4614 | 129 | 0.0 (38800) | 1038.4 (140) | 600.0 (82) |
| Revenue_database | Note | object | 227054 | 224314 | 98.7932 | 17 | Hausse de MRR pendant une période facturée (936) | Refacturation absente de la v2 (780) | Ligne v6 n°21 sans Start date : ancrage déc./juin observé dans l'ancien Forecast, validé le 28/09/2026. (186) |
| Revenue_database | Scenario | object | 227054 | 0 | 0.0 | 2 | Sales - Funnel (113878) | Board - Forecast (113176) |
| Query1 | Amount Inc VAT | float64 | 227054 | 3292 | 1.4499 | 746 | 6000.0 (23438) | 3000.0 (11230) | 12000.0 (9296) |
| Query1 | Amount VAT | float64 | 227054 | 3292 | 1.4499 | 593 | 1000.0 (23542) | 0.0 (23094) | 500.0 (9878) |
| Query1 | Date payment expected | float64 | 227054 | 122220 | 53.8286 | 476 | 46053.0 (1664) | 46025.0 (1408) | 46087.0 (1304) |
| Query1 | Date paid | float64 | 227054 | 58228 | 25.645 | 1199 | 46010.0 (1352) | 46140.0 (1040) | 44312.0 (1036) |
| Query1 | Revenue category | object | 227054 | 3292 | 1.4499 | 5 | License (180566) | Services (35396) | T&E recharge (3428) |
| Query1 | Base Amount Ex VAT | float64 | 227054 | 3292 | 1.4499 | 717 | 5000.0 (24514) | 2500.0 (10294) | 10000.0 (9270) |
| Query1 | End customer | object | 227054 | 3292 | 1.4499 | 81 | Alpiq (21674) | Engie (16586) | La Poste (13486) |
| Query1 | Billable customer | object | 227054 | 0 | 0.0 | 85 | Alpiq (19666) | Engie (17396) | Ingenico (13262) |
| Query1 | Project | object | 227054 | 31298 | 13.7844 | 76 | XXX (39426) | BSCC (12320) | Retail B2C FR (12308) |
| Query1 | TransType | object | 227054 | 3292 | 1.4499 | 4 | Invoice (144376) | Forecast (38056) | Accrual (31214) |
| Query1 | Sales status | object | 227054 | 0 | 0.0 | 5 | Carry-over (208204) | Not categorized (11080) | Upsell (4098) |
| Query1 | Key | object | 227054 | 0 | 0.0 | 19924 | SUALQ-FR-B2C12/31/2025Board - Forecast (175) | SUALQ-FR-B2C1/31/2026Board - Forecast (175) | SUALQ-FR-B2C4/30/2026Sales - Funnel (175) |
| Query1 | Aging Bucket | object | 227054 | 0 | 0.0 | 5 | 0 - 30 days (124808) | > 90 days (57346) | Current gross (40620) |
| Query1 | Days Past Due | float64 | 227054 | 122220 | 53.8286 | 476 | 255.0 (1664) | 283.0 (1408) | 221.0 (1304) |
| Query1 | Revenue ITD | float64 | 227054 | 3292 | 1.4499 | 2341 | 0.0 (101408) | 5000.0 (13148) | 2500.0 (5542) |
| Query1 | Duration | float64 | 227054 | 3292 | 1.4499 | 23 | 1.0 (187526) | 0.0 (16290) | 12.0 (13246) |
| Query1 | Period | int64 | 227054 | 0 | 0.0 | 226 | 45961 (2476) | 46203 (2453) | 46173 (2451) |
| Query1 | MRR | float64 | 227054 | 3292 | 1.4499 | 287 | 0.0 (211894) | 5000.0 (1234) | 2500.0 (584) |
| Query1 | Revenue MTD | float64 | 227054 | 3292 | 1.4499 | 1290 | 0.0 (210645) | 5000.0 (932) | 2500.0 (396) |
| Query1 | Source | object | 227054 | 3292 | 1.4499 | 3 | Legacy (118928) | Pennylane (67224) | Forecast (37610) |
| Query1 | BillingVAT | float64 | 227054 | 3292 | 1.4499 | 746 | 0.0 (215347) | 6000.0 (902) | 3000.0 (432) |
| Query1 | Collections | float64 | 227054 | 3292 | 1.4499 | 731 | 0.0 (215485) | 6000.0 (890) | 3000.0 (432) |
| Query1 | VATAR_Booked | float64 | 227054 | 3292 | 1.4499 | 593 | 0.0 (216181) | 1000.0 (906) | 500.0 (380) |
| Query1 | VATAR_Due | float64 | 227054 | 3292 | 1.4499 | 579 | 0.0 (216315) | 1000.0 (894) | 500.0 (380) |
| Query1 | Short code | object | 227054 | 3292 | 1.4499 | 138 | SUALQ (20866) | SUENG (16044) | SUING (12408) |
| Query1 | Long code | object | 227054 | 3292 | 1.4499 | 185 | SUALQ-FR-B2C (17116) | SULAP-FR-BSC (11884) | SUING-FR-AND (9166) |
| Query1 | Invoice ID | object | 227054 | 3366 | 1.4825 | 3178 | 01/12/2026 (2954) | 01/12/2027 (2914) | 01/11/2027 (2758) |
| Query1 | VAT rate | float64 | 227054 | 3292 | 1.4499 | 2 | 0.2 (200668) | 0.0 (23094) |
| Query1 | Invoice Line ID | float64 | 227054 | 161332 | 71.0545 | 1009 | 2050197262.0 (198) | 2049615003.0 (198) | 1099213975.0 (156) |
| Query1 | Revenue sub-category | object | 227054 | 87870 | 38.7 | 421 | Advanced Support (30156) | License Entreprise (19212) | License Enterprise (12552) |
| Query1 | Invoice date | float64 | 227054 | 3292 | 1.4499 | 702 | 46722.0 (2966) | 46357.0 (2954) | 46692.0 (2810) |
| Query1 | Accrual date | float64 | 227054 | 3292 | 1.4499 | 486 | 45992.0 (3316) | 45658.0 (3302) | 45627.0 (3008) |
| Query1 | Period start date | float64 | 227054 | 3292 | 1.4499 | 443 | 45992.0 (3316) | 45658.0 (3302) | 46357.0 (3030) |
| Query1 | Period end date | float64 | 227054 | 3292 | 1.4499 | 413 | 46022.0 (4022) | 45991.0 (3496) | 46387.0 (3336) |
| Query1 | Payment terms | object | 227054 | 161332 | 71.0545 | 4 | 60_days (40694) | 30_days (21830) | custom (2412) |
| Query1 | Due date | float64 | 227054 | 161332 | 71.0545 | 285 | 46025.0 (1408) | 46087.0 (1356) | 46053.0 (1300) |
| Query1 | Payment status | object | 227054 | 3292 | 1.4499 | 4 | Paid (118566) | True (58500) | Unpaid (39474) |
| Query1 | Bad debt status | object | 227054 | 69014 | 30.3954 | 2 | False (157678) | True (362) |
| Query1 | Bad debt transfer date | float64 | 227054 | 226692 | 99.8406 | 1 | 42852.0 (362) |
| Query1 | Currency | object | 227054 | 3292 | 1.4499 | 1 | EUR (223762) |
| Query1 | Deal status | object | 227054 | 0 | 0.0 | 3 | Backlog (223904) | Open (2390) | Closed (760) |
| Query1 | Deferred subscription | float64 | 227054 | 3292 | 1.4499 | 1662 | 0.0 (218596) | -52100.0 (56) | -41517.0 (22) |
| Query1 | AccruedRev incl VAT | float64 | 227054 | 187294 | 82.4887 | 134 | 0.0 (38734) | 6230.4 (140) | 3600.0 (82) |
| Query1 | Accrued excl VAT | float64 | 227054 | 188250 | 82.9098 | 4 | 0.0 (38730) | 6750.0 (36) | -1558.0 (36) |
| Query1 | VAT_Accrued | float64 | 227054 | 187232 | 82.4614 | 129 | 0.0 (38800) | 1038.4 (140) | 600.0 (82) |
| Query1 | Note | object | 227054 | 224314 | 98.7932 | 17 | Hausse de MRR pendant une période facturée (936) | Refacturation absente de la v2 (780) | Ligne v6 n°21 sans Start date : ancrage déc./juin observé dans l'ancien Forecast, validé le 28/09/2026. (186) |
| Query1 | Scenario | object | 227054 | 0 | 0.0 | 2 | Sales - Funnel (113878) | Board - Forecast (113176) |

## 2. Valeurs distinctes et fréquences

### `Source`

| sheet | column | value | count | pct | present |
|---|---|---|---|---|---|
| Revenue_database | Source | Legacy | 118928 | 52.3787 | True |
| Revenue_database | Source | Pennylane | 67224 | 29.6071 | True |
| Revenue_database | Source | Forecast | 37610 | 16.5643 | True |
| Revenue_database | Source | <VIDE> | 3292 | 1.4499 | True |
| Query1 | Source | Legacy | 118928 | 52.3787 | True |
| Query1 | Source | Pennylane | 67224 | 29.6071 | True |
| Query1 | Source | Forecast | 37610 | 16.5643 | True |
| Query1 | Source | <VIDE> | 3292 | 1.4499 | True |

### `Payment status`

| sheet | column | value | count | pct | present |
|---|---|---|---|---|---|
| Revenue_database | Payment status | Paid | 118566 | 52.2193 | True |
| Revenue_database | Payment status | True | 58500 | 25.7648 | True |
| Revenue_database | Payment status | Unpaid | 39474 | 17.3853 | True |
| Revenue_database | Payment status | False | 7222 | 3.1807 | True |
| Revenue_database | Payment status | <VIDE> | 3292 | 1.4499 | True |
| Query1 | Payment status | Paid | 118566 | 52.2193 | True |
| Query1 | Payment status | True | 58500 | 25.7648 | True |
| Query1 | Payment status | Unpaid | 39474 | 17.3853 | True |
| Query1 | Payment status | False | 7222 | 3.1807 | True |
| Query1 | Payment status | <VIDE> | 3292 | 1.4499 | True |

### `Deal status`

| sheet | column | value | count | pct | present |
|---|---|---|---|---|---|
| Revenue_database | Deal status | Backlog | 223904 | 98.6127 | True |
| Revenue_database | Deal status | Open | 2390 | 1.0526 | True |
| Revenue_database | Deal status | Closed | 760 | 0.3347 | True |
| Query1 | Deal status | Backlog | 223904 | 98.6127 | True |
| Query1 | Deal status | Open | 2390 | 1.0526 | True |
| Query1 | Deal status | Closed | 760 | 0.3347 | True |

### `Sales status`

| sheet | column | value | count | pct | present |
|---|---|---|---|---|---|
| Revenue_database | Sales status | Carry-over | 208204 | 91.698 | True |
| Revenue_database | Sales status | Not categorized | 11080 | 4.8799 | True |
| Revenue_database | Sales status | Upsell | 4098 | 1.8049 | True |
| Revenue_database | Sales status | Downsell | 1916 | 0.8439 | True |
| Revenue_database | Sales status | New | 1756 | 0.7734 | True |
| Query1 | Sales status | Carry-over | 208204 | 91.698 | True |
| Query1 | Sales status | Not categorized | 11080 | 4.8799 | True |
| Query1 | Sales status | Upsell | 4098 | 1.8049 | True |
| Query1 | Sales status | Downsell | 1916 | 0.8439 | True |
| Query1 | Sales status | New | 1756 | 0.7734 | True |

### `Scenario`

| sheet | column | value | count | pct | present |
|---|---|---|---|---|---|
| Revenue_database | Scenario | Sales - Funnel | 113878 | 50.1546 | True |
| Revenue_database | Scenario | Board - Forecast | 113176 | 49.8454 | True |
| Query1 | Scenario | Sales - Funnel | 113878 | 50.1546 | True |
| Query1 | Scenario | Board - Forecast | 113176 | 49.8454 | True |

### `TransType`

| sheet | column | value | count | pct | present |
|---|---|---|---|---|---|
| Revenue_database | TransType | Invoice | 144376 | 63.5866 | True |
| Revenue_database | TransType | Forecast | 38056 | 16.7608 | True |
| Revenue_database | TransType | Accrual | 31214 | 13.7474 | True |
| Revenue_database | TransType | Credit note | 10116 | 4.4553 | True |
| Revenue_database | TransType | <VIDE> | 3292 | 1.4499 | True |
| Query1 | TransType | Invoice | 144376 | 63.5866 | True |
| Query1 | TransType | Forecast | 38056 | 16.7608 | True |
| Query1 | TransType | Accrual | 31214 | 13.7474 | True |
| Query1 | TransType | Credit note | 10116 | 4.4553 | True |
| Query1 | TransType | <VIDE> | 3292 | 1.4499 | True |

### `Revenue category`

| sheet | column | value | count | pct | present |
|---|---|---|---|---|---|
| Revenue_database | Revenue category | License | 180566 | 79.5256 | True |
| Revenue_database | Revenue category | Services | 35396 | 15.5892 | True |
| Revenue_database | Revenue category | T&E recharge | 3428 | 1.5098 | True |
| Revenue_database | Revenue category | <VIDE> | 3292 | 1.4499 | True |
| Revenue_database | Revenue category | Facilities recharge | 2344 | 1.0324 | True |
| Revenue_database | Revenue category | Other | 2028 | 0.8932 | True |
| Query1 | Revenue category | License | 180566 | 79.5256 | True |
| Query1 | Revenue category | Services | 35396 | 15.5892 | True |
| Query1 | Revenue category | T&E recharge | 3428 | 1.5098 | True |
| Query1 | Revenue category | <VIDE> | 3292 | 1.4499 | True |
| Query1 | Revenue category | Facilities recharge | 2344 | 1.0324 | True |
| Query1 | Revenue category | Other | 2028 | 0.8932 | True |

## 3. Complétude des colonnes critiques

| sheet | column | n_missing | pct_missing | n_distinct | dtype | is_critical |
|---|---|---|---|---|---|---|
| Revenue_database | End customer | 3292 | 1.4499 | 81 | object | True |
| Revenue_database | Long code | 3292 | 1.4499 | 185 | object | True |
| Revenue_database | TransType | 3292 | 1.4499 | 4 | object | True |
| Revenue_database | Invoice ID | 3366 | 1.4825 | 3178 | object | True |
| Revenue_database | Source | 3292 | 1.4499 | 3 | object | True |
| Revenue_database | Period | 0 | 0.0 | 226 | datetime64[ns] | True |
| Revenue_database | Revenue category | 3292 | 1.4499 | 5 | object | True |
| Revenue_database | Invoice date | 3292 | 1.4499 | 702 | datetime64[ns] | True |
| Revenue_database | Payment terms | 161332 | 71.0545 | 4 | object | True |
| Revenue_database | Due date | 161332 | 71.0545 | 285 | datetime64[ns] | True |
| Revenue_database | Payment status | 3292 | 1.4499 | 4 | object | True |
| Revenue_database | Date paid | 58228 | 25.645 | 1199 | datetime64[ns] | True |
| Revenue_database | Date payment expected | 122220 | 53.8286 | 476 | datetime64[ns] | True |
| Revenue_database | Base Amount Ex VAT | 3292 | 1.4499 | 717 | float64 | True |
| Revenue_database | Amount Inc VAT | 3292 | 1.4499 | 746 | float64 | True |
| Revenue_database | Scenario | 0 | 0.0 | 2 | object | True |
| Query1 | Amount Inc VAT | 3292 | 1.4499 | 746 | float64 | True |
| Query1 | Date payment expected | 122220 | 53.8286 | 476 | float64 | True |
| Query1 | Date paid | 58228 | 25.645 | 1199 | float64 | True |
| Query1 | Revenue category | 3292 | 1.4499 | 5 | object | True |
| Query1 | Base Amount Ex VAT | 3292 | 1.4499 | 717 | float64 | True |
| Query1 | End customer | 3292 | 1.4499 | 81 | object | True |
| Query1 | TransType | 3292 | 1.4499 | 4 | object | True |
| Query1 | Period | 0 | 0.0 | 226 | int64 | True |
| Query1 | Source | 3292 | 1.4499 | 3 | object | True |
| Query1 | Long code | 3292 | 1.4499 | 185 | object | True |
| Query1 | Invoice ID | 3366 | 1.4825 | 3178 | object | True |
| Query1 | Invoice date | 3292 | 1.4499 | 702 | float64 | True |
| Query1 | Payment terms | 161332 | 71.0545 | 4 | object | True |
| Query1 | Due date | 161332 | 71.0545 | 285 | float64 | True |
| Query1 | Payment status | 3292 | 1.4499 | 4 | object | True |
| Query1 | Scenario | 0 | 0.0 | 2 | object | True |

Colonnes avec valeurs manquantes (toutes colonnes, extrait CSV `missingness.csv`) :

| sheet | column | n_missing | pct_missing | n_distinct | dtype | is_critical |
|---|---|---|---|---|---|---|
| Revenue_database | End customer | 3292 | 1.4499 | 81 | object | True |
| Revenue_database | Short code | 3292 | 1.4499 | 138 | object | False |
| Revenue_database | Long code | 3292 | 1.4499 | 185 | object | True |
| Revenue_database | Project | 31298 | 13.7844 | 76 | object | False |
| Revenue_database | TransType | 3292 | 1.4499 | 4 | object | True |
| Revenue_database | Invoice ID | 3366 | 1.4825 | 3178 | object | True |
| Revenue_database | VAT rate | 3292 | 1.4499 | 2 | float64 | False |
| Revenue_database | Invoice Line ID | 161332 | 71.0545 | 1009 | float64 | False |
| Revenue_database | Source | 3292 | 1.4499 | 3 | object | True |
| Revenue_database | Revenue category | 3292 | 1.4499 | 5 | object | True |
| Revenue_database | Revenue sub-category | 87870 | 38.7 | 421 | object | False |
| Revenue_database | Invoice date | 3292 | 1.4499 | 702 | datetime64[ns] | True |
| Revenue_database | Accrual date | 3292 | 1.4499 | 486 | datetime64[ns] | False |
| Revenue_database | Period start date | 3292 | 1.4499 | 443 | datetime64[ns] | False |
| Revenue_database | Period end date | 3292 | 1.4499 | 413 | datetime64[ns] | False |
| Revenue_database | Duration | 3292 | 1.4499 | 20 | float64 | False |
| Revenue_database | Payment terms | 161332 | 71.0545 | 4 | object | True |
| Revenue_database | Due date | 161332 | 71.0545 | 285 | datetime64[ns] | True |
| Revenue_database | Payment status | 3292 | 1.4499 | 4 | object | True |
| Revenue_database | Date paid | 58228 | 25.645 | 1199 | datetime64[ns] | True |
| Revenue_database | Date payment expected | 122220 | 53.8286 | 476 | datetime64[ns] | True |
| Revenue_database | Bad debt status | 69014 | 30.3954 | 2 | float64 | False |
| Revenue_database | Bad debt transfer date | 226692 | 99.8406 | 1 | datetime64[ns] | False |
| Revenue_database | Currency | 3292 | 1.4499 | 1 | object | False |
| Revenue_database | Base Amount Ex VAT | 3292 | 1.4499 | 717 | float64 | True |
| Revenue_database | Amount Inc VAT | 3292 | 1.4499 | 746 | float64 | True |
| Revenue_database | Amount VAT | 3292 | 1.4499 | 593 | float64 | False |
| Revenue_database | MRR | 3292 | 1.4499 | 287 | float64 | False |
| Revenue_database | Revenue ITD | 3292 | 1.4499 | 2341 | float64 | False |
| Revenue_database | Deferred subscription | 3292 | 1.4499 | 1662 | float64 | False |
| Revenue_database | Revenue MTD | 3292 | 1.4499 | 1290 | float64 | False |
| Revenue_database | AccruedRev incl VAT | 187294 | 82.4887 | 134 | float64 | False |
| Revenue_database | Accrued excl VAT | 188250 | 82.9098 | 4 | float64 | False |
| Revenue_database | BillingVAT | 3292 | 1.4499 | 746 | float64 | False |
| Revenue_database | Collections | 3292 | 1.4499 | 731 | float64 | False |
| Revenue_database | VATAR_Booked | 3292 | 1.4499 | 593 | float64 | False |
| Revenue_database | VATAR_Due | 3292 | 1.4499 | 579 | float64 | False |
| Revenue_database | VAT_Accrued | 187232 | 82.4614 | 129 | float64 | False |
| Revenue_database | Note | 224314 | 98.7932 | 17 | object | False |
| Query1 | Amount Inc VAT | 3292 | 1.4499 | 746 | float64 | True |
| Query1 | Amount VAT | 3292 | 1.4499 | 593 | float64 | False |
| Query1 | Date payment expected | 122220 | 53.8286 | 476 | float64 | True |
| Query1 | Date paid | 58228 | 25.645 | 1199 | float64 | True |
| Query1 | Revenue category | 3292 | 1.4499 | 5 | object | True |
| Query1 | Base Amount Ex VAT | 3292 | 1.4499 | 717 | float64 | True |
| Query1 | End customer | 3292 | 1.4499 | 81 | object | True |
| Query1 | Project | 31298 | 13.7844 | 76 | object | False |
| Query1 | TransType | 3292 | 1.4499 | 4 | object | True |
| Query1 | Days Past Due | 122220 | 53.8286 | 476 | float64 | False |
| Query1 | Revenue ITD | 3292 | 1.4499 | 2341 | float64 | False |
| Query1 | Duration | 3292 | 1.4499 | 23 | float64 | False |
| Query1 | MRR | 3292 | 1.4499 | 287 | float64 | False |
| Query1 | Revenue MTD | 3292 | 1.4499 | 1290 | float64 | False |
| Query1 | Source | 3292 | 1.4499 | 3 | object | True |
| Query1 | BillingVAT | 3292 | 1.4499 | 746 | float64 | False |
| Query1 | Collections | 3292 | 1.4499 | 731 | float64 | False |
| Query1 | VATAR_Booked | 3292 | 1.4499 | 593 | float64 | False |
| Query1 | VATAR_Due | 3292 | 1.4499 | 579 | float64 | False |
| Query1 | Short code | 3292 | 1.4499 | 138 | object | False |
| Query1 | Long code | 3292 | 1.4499 | 185 | object | True |
| *… 19 lignes supplémentaires dans le CSV* |  |

## 4. Contrôle de normalisation des statuts

Règle : `Paid`/`True` → `True` ; `Unpaid`/`False` → `False` ; vide ou inconnu → `NA` (jamais `False`).

| sheet | raw_value | payment_status_norm | status_quality | n |
|---|---|---|---|---|
| Revenue_database | False | False | KNOWN | 7222 |
| Revenue_database | Paid | True | KNOWN | 118566 |
| Revenue_database | True | True | KNOWN | 58500 |
| Revenue_database | Unpaid | False | KNOWN | 39474 |
| Revenue_database | <VIDE> | <NA> | MISSING | 3292 |
| Query1 | False | False | KNOWN | 7222 |
| Query1 | Paid | True | KNOWN | 118566 |
| Query1 | True | True | KNOWN | 58500 |
| Query1 | Unpaid | False | KNOWN | 39474 |
| Query1 | <VIDE> | <NA> | MISSING | 3292 |

Synthèse par feuille :

| sheet | n_rows | n_known_true | n_known_false | n_missing | n_unknown |
|---|---|---|---|---|---|
| Revenue_database | 227054 | 177066 | 46696 | 3292 | 0 |
| Query1 | 227054 | 177066 | 46696 | 3292 | 0 |

## 5. Doublons exacts et clés candidates par scénario

Les clés testées sont des **candidats audités** : aucune n'est déclarée unique à ce stade (grain à démontrer en T2).

| sheet | check_type | key | scenario | n_rows_considered | n_duplicate_groups | n_rows_in_duplicates | n_extra_rows | note |
|---|---|---|---|---|---|---|---|---|
| Revenue_database | exact_row | <toutes les colonnes> | TOUS | 227054 | 4 | 8 | 4 |  |
| Revenue_database | candidate_key | Invoice ID | TOUS | 227054 | 3179 | 227054 | 223875 |  |
| Revenue_database | candidate_key | Invoice ID | Board - Forecast | 113176 | 3179 | 113176 | 109997 |  |
| Revenue_database | candidate_key | Invoice ID | Sales - Funnel | 113878 | 3179 | 113878 | 110699 |  |
| Revenue_database | candidate_key | Invoice ID + Scenario | TOUS | 227054 | 6358 | 227054 | 220696 |  |
| Revenue_database | candidate_key | Invoice ID + Scenario | Board - Forecast | 113176 | 3179 | 113176 | 109997 |  |
| Revenue_database | candidate_key | Invoice ID + Scenario | Sales - Funnel | 113878 | 3179 | 113878 | 110699 |  |
| Revenue_database | candidate_key | Source + Invoice ID + Scenario | TOUS | 227054 | 6360 | 227054 | 220694 |  |
| Revenue_database | candidate_key | Source + Invoice ID + Scenario | Board - Forecast | 113176 | 3180 | 113176 | 109996 |  |
| Revenue_database | candidate_key | Source + Invoice ID + Scenario | Sales - Funnel | 113878 | 3180 | 113878 | 110698 |  |
| Query1 | exact_row | <toutes les colonnes> | TOUS | 227054 | 4 | 8 | 4 |  |
| Query1 | candidate_key | Invoice ID | TOUS | 227054 | 3179 | 227054 | 223875 |  |
| Query1 | candidate_key | Invoice ID | Board - Forecast | 113176 | 3179 | 113176 | 109997 |  |
| Query1 | candidate_key | Invoice ID | Sales - Funnel | 113878 | 3179 | 113878 | 110699 |  |
| Query1 | candidate_key | Invoice ID + Scenario | TOUS | 227054 | 6358 | 227054 | 220696 |  |
| Query1 | candidate_key | Invoice ID + Scenario | Board - Forecast | 113176 | 3179 | 113176 | 109997 |  |
| Query1 | candidate_key | Invoice ID + Scenario | Sales - Funnel | 113878 | 3179 | 113878 | 110699 |  |
| Query1 | candidate_key | Source + Invoice ID + Scenario | TOUS | 227054 | 6360 | 227054 | 220694 |  |
| Query1 | candidate_key | Source + Invoice ID + Scenario | Board - Forecast | 113176 | 3180 | 113176 | 109996 |  |
| Query1 | candidate_key | Source + Invoice ID + Scenario | Sales - Funnel | 113878 | 3180 | 113878 | 110698 |  |

## 6. Contrôle des dates et des types

| sheet | column | n_total | n_missing_input | n_datetime_passthrough | n_excel_serial | n_text_parsed | n_invalid | n_implausible | min_date | max_date | dtype_source | column_origin |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Revenue_database | Invoice date | 227054 | 3292 | 223762 | 0 | 0 | 0 | 0 | 2015-01-01 | 2027-12-15 | datetime64[ns] | config |
| Revenue_database | Date paid | 227054 | 58228 | 168826 | 0 | 0 | 0 | 0 | 2001-09-28 | 2026-09-18 | datetime64[ns] | config |
| Revenue_database | Date payment expected | 227054 | 122220 | 104834 | 0 | 0 | 0 | 0 | 2024-05-16 | 2028-04-02 | datetime64[ns] | config |
| Revenue_database | Due date | 227054 | 161332 | 65722 | 0 | 0 | 0 | 0 | 2024-05-16 | 2026-11-08 | datetime64[ns] | config |
| Revenue_database | Period start date | 227054 | 3292 | 223762 | 0 | 0 | 0 | 0 | 2014-12-01 | 2027-12-15 | datetime64[ns] | config |
| Revenue_database | Period end date | 227054 | 3292 | 223762 | 0 | 0 | 0 | 0 | 2014-12-31 | 2028-12-14 | datetime64[ns] | config |
| Revenue_database | Accrual date | 227054 | 3292 | 223762 | 0 | 0 | 0 | 0 | 2015-01-01 | 2027-12-15 | datetime64[ns] | config |
| Revenue_database | Bad debt transfer date | 227054 | 226692 | 362 | 0 | 0 | 0 | 0 | 2017-04-27 | 2017-04-27 | datetime64[ns] | nom_de_colonne |
| Query1 | Invoice date | 227054 | 3292 | 0 | 223762 | 0 | 0 | 0 | 2015-01-01 | 2027-12-15 | float64 | config |
| Query1 | Date paid | 227054 | 58228 | 0 | 168826 | 0 | 0 | 0 | 2001-09-28 | 2026-09-18 | float64 | config |
| Query1 | Date payment expected | 227054 | 122220 | 0 | 104834 | 0 | 0 | 0 | 2024-05-16 | 2028-04-02 | float64 | config |
| Query1 | Due date | 227054 | 161332 | 0 | 65722 | 0 | 0 | 0 | 2024-05-16 | 2026-11-08 | float64 | config |
| Query1 | Period start date | 227054 | 3292 | 0 | 223762 | 0 | 0 | 0 | 2014-12-01 | 2027-12-15 | float64 | config |
| Query1 | Period end date | 227054 | 3292 | 0 | 223762 | 0 | 0 | 0 | 2014-12-31 | 2028-12-14 | float64 | config |
| Query1 | Accrual date | 227054 | 3292 | 0 | 223762 | 0 | 0 | 0 | 2015-01-01 | 2027-12-15 | float64 | config |
| Query1 | Bad debt transfer date | 227054 | 226692 | 0 | 362 | 0 | 0 | 0 | 2017-04-27 | 2017-04-27 | float64 | nom_de_colonne |

Le détail des types par colonne figure dans le tableau de schéma (section 1) et dans `sheet_schema.csv`.

## 7. Comparaison des feuilles Revenue_database / Query1

| metric | value |
|---|---|
| n_rows_Revenue_database | 227054 |
| n_rows_Query1 | 227054 |
| n_columns_common | 44 |
| n_columns_only_Revenue_database | 0 |
| n_columns_only_Query1 | 3 |
| columns_only_Revenue_database | <aucune> |
| columns_only_Query1 | Key, Aging Bucket, Days Past Due |
| n_duplicate_rows_exact_a | 4 |
| n_duplicate_rows_exact_b | 4 |
| hash_method | addition uint64 des hashes par colonne |
| columns_with_dtype_differences | Period, Invoice date, Accrual date, Period start date, Period end date, Due date, Date paid, Date payment expected, Bad debt status, Bad debt transfer date |
| canonicalization_rules | Period:datetime_vs_serial | Invoice date:datetime_vs_serial | Accrual date:datetime_vs_serial | Period start date:datetime_vs_serial | Period end date:datetime_vs_serial | Due date:datetime_vs_serial | Date paid:datetime_vs_serial | Date payment expected:datetime_vs_serial | Bad debt status:object_to_numeric | Bad debt transfer date:datetime_vs_serial |
| n_columns_with_different_values | 1 |
| columns_with_different_values | Duration |
| comparison_method | multiset de hachages (colonnes communes) |
| n_rows_shared_value_a_and_b | 453736 |
| n_rows_value_only_Revenue_database | 186 |
| n_rows_value_only_Query1 | 186 |
| n_distinct_hashes_a | 227046 |
| n_distinct_hashes_b | 227046 |
| n_hash_values_with_delta | 372 |

**Lecture** : 453736/454108 lignes (99.92 %) appariées en multiset après normalisation technique (règles appliquées : Period:datetime_vs_serial | Invoice date:datetime_vs_serial | Accrual date:datetime_vs_serial | Period start date:datetime_vs_serial | Period end date:datetime_vs_serial | Due date:datetime_vs_serial | Date paid:datetime_vs_serial | Date payment expected:datetime_vs_serial | Bad debt status:object_to_numeric | Bad debt transfer date:datetime_vs_serial). 372 valeurs de hachage diffèrent : 186 lignes présentes uniquement dans Revenue_database, 186 uniquement dans Query1. Colonnes dont les multiset de valeurs diffèrent entre les feuilles : Duration. L'égalité du nombre de lignes ne prouve pas l'équivalence des feuilles ; la feuille de référence reste à arbitrer (OPEN_DECISION).

## 8. Contrôles d'intégrité

| control | value |
|---|---|
| lignes_lues_par_feuille | {'Revenue_database': 227054, 'Query1': 227054} |
| lignes_supprimees | 0 |
| colonnes_modifiees | 0 |
| sha256_inchange | True |
| ecriture_dans_source | aucune (lecture seule) |
| modelisation_executee | False |

## 9. Journal des transformations

| step | seconds | sha256 | size_bytes | rows | n_delta | unchanged | n_files | enabled | format |
|---|---|---|---|---|---|---|---|---|---|
| sha256_source_avant | 0.166 | e577d3c5fc6c06249ab983fd68a09c51b138dd327f38a3e0b00f6b2147c28938 | 72567276.0 |  |  |  |  |  |  |
| lecture_feuilles | 78.814 |  |  | {'Revenue_database': 227054, 'Query1': 227054} |  |  |  |  |  |
| controles_Revenue_database | 4.287 |  |  | 227054 |  |  |  |  |  |
| controles_Query1 | 5.299 |  |  | 227054 |  |  |  |  |  |
| comparaison_feuilles | 2.857 |  |  |  | 372.0 |  |  |  |  |
| sha256_source_apres | 0.072 |  |  |  |  | True |  |  |  |
| ecriture_csv | 0.009 |  |  |  |  |  | 8.0 |  |  |
| copies_t1 | 0.983 |  |  |  |  |  |  | True | parquet |

## 10. Questions métier non résolues (OPEN_DECISION)

- OPEN_DECISION OD-02: Date payment expected est-elle une date théorique existante, une échéance calculée ou une date déjà prédite ?
- OPEN_DECISION OD-04: la colonne Sales status existe-t-elle et quelle est sa sémantique ?
- OPEN_DECISION OD-06: quel scénario est la référence de la prévision consolidée ?
- OPEN_DECISION OD-07: la clé d'événement Forecast auditée en T2 est-elle la clé canonique définitive ?
- OPEN_DECISION OD-08: existe-t-il un lettrage permettant d'identifier les avoirs liés à une facture ?
- OPEN_DECISION OD-09: les paiements historiques représentent-ils le règlement intégral de la facture ?
- OPEN_DECISION OD-10: quelle date de snapshot permet de simuler une prédiction historique « telle qu'on l'aurait connue » ?

## 11. Limites de ce rapport

- La comparaison des feuilles repose sur un multiset de hachages de colonnes communes : elle ne prouve pas l'équivalence ligne par ligne ni le grain.
- Les clés candidates sont auditées, pas validées : l'identité d'événement et la table canonique sont traitées en T2.
- Les contradictions de paiement (statut/date/avoir) ne sont pas résolues ici.
- Copies Parquet produites.
- Aucune modélisation ni statistique de délai n'est produite en T1.

**Ce rapport ne déclare pas les données prêtes** : les écarts de grain, le statut des scénarios et les contradictions de paiement ne sont pas encore expliqués (étapes T2 et suivantes).
