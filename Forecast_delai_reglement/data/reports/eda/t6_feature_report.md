# T6 — Features as-of

- Run : `cca009f82b0d`
- Version : `T6-FEATURES-V1`
- Date : 2026-10-26T12:43:11.302238+00:00
- Durée : 44.0 s

## Volumétrie

- Factures canoniques : **2,415**
- Affectations T5 : **7,737**
- Lignes de features : **7,737**
- Lignes éligibles au modèle : **7,411**
- Features primaires : **27**
- Lignes avec historique client : **6,913**
- Partitions écrites : **8**

## Contrôles

- Échecs : **0**
- Invariance aux paiements futurs : **PASS** (0 différence(s))

| check_id | status | detail |
|---|---|---|
| T6-01 | PASS | toutes les features primaires sont présentes |
| T6-02 | PASS | aucune colonne interdite dans X |
| T6-03 | PASS | lignes Forecast dans les features: 0 |
| T6-04 | PASS | doublons partition/target: 0 |
| T6-05 | PASS | features non strictement antérieures à la facture: 0 |
| T6-06 | PASS | features incohérentes entre partitions: 0 |
| T6-07 | PASS | compteurs d'historique incohérents: 0 |
| T6-08 | PASS | cibles durée/événement invalides: 0 |
| T6-09 | PASS | dictionnaire complet |
| T6-10 | PASS | paiements futurs modifiés après 2024-12-31: 0 différence(s) sur les features passées |

## Répartition par bloc

| block | rows |
|---|---|
| calibration | 2162 |
| selection | 3160 |
| test | 2415 |

## Limites

- Aucune imputation : les valeurs manquantes restent visibles pour T7/T8.
- Aucun montant, devise, statut ou date de paiement n'entre dans X.
- L'as-of reste reconstruit depuis `Date paid` (OD-10), sans snapshot natif.
- Aucun modèle, seuil ou prédiction n'est produit en T6.
