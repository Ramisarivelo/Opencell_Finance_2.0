# T3 — Rapport cibles de survie

- **Run** : `517ae9e203da`
- **Généré le** : 2026-10-25T14:34:05+00:00 (UTC)
- **Script** : `scripts/build_survival_targets.py` v1.0.0 (package v0.1.0)
- **Entrée** : `C:\Environnement_python_data_science\Forecast_delai_reglement\data\t1\Revenue_database.csv` (t1_csv)
- **SHA-256 entrée** : `7baea79c27539d6babbc513e492756c608aede20914240be4dbde9155abe504d`
- **Entrée inchangée après traitement** : **True**
- **Clôture** : `2026-09` -> **2026-09-30**
- **Python** 3.12.7 · pandas 3.0.3
- **Durée totale** : 384.695 s
- **Modélisation exécutée** : **False**
- **Données déclarées prêtes** : **False**
- **Violations d'acceptation** : **0**

Commandes de reproduction :

```bash
python -m pip install -r requirements.txt
python scripts/build_survival_targets.py --cutoff 2026-09
python -m pytest -q
```

## 1. Synthèse des cibles

Formules (Spécification §3.1) : payé au plus tard à la clôture -> `event=1`, durée = Date paid − Invoice date ; ouvert ou payé après -> censure `event=0`, suivi = clôture − Invoice date.

| metric | value |
|---|---|
| cutoff | 2026-09 |
| n_target_rows | 2415 |
| n_state_CANDIDATE | 2217 |
| n_state_CENSORED | 112 |
| n_state_EXCLUDED_LABEL | 33 |
| n_state_REVIEW | 53 |
| n_event_observed | 2217 |
| n_event_censored | 112 |
| candidate_duration_min_days | 0.0 |
| candidate_duration_median_days | 60.0 |
| candidate_duration_max_days | 884.0 |
| censored_followup_min_days | 21.0 |
| censored_followup_median_days | 90.0 |
| censored_followup_max_days | 329.0 |
| reason_PAID_ON_OR_BEFORE_CUTOFF | 2217 |
| reason_OPEN_AT_CUTOFF | 112 |
| reason_PAYMENT_BEFORE_INVOICE_DATE | 33 |
| reason_CANONICAL_QUALITY:REVIEW_IDENTITY_CONFLICT | 27 |
| reason_PAID_WITHOUT_DATE | 22 |
| reason_CANONICAL_QUALITY:REVIEW_DATE_PAID_CONFLICT | 2 |
| reason_CANONICAL_QUALITY:REVIEW_INVOICE_DATE_CONFLICT | 2 |

## 2. Exclusions et revues par motif

Chaque facture non labellisée reçoit un état et un motif explicites (BR-05/06, §6.2).

| target_state | target_reason | n | proportion |
|---|---|---|---|
| CANDIDATE | PAID_ON_OR_BEFORE_CUTOFF | 2217 | 0.9180124223602485 |
| CENSORED | OPEN_AT_CUTOFF | 112 | 0.0463768115942029 |
| EXCLUDED_LABEL | PAYMENT_BEFORE_INVOICE_DATE | 33 | 0.013664596273291925 |
| REVIEW | CANONICAL_QUALITY:REVIEW_IDENTITY_CONFLICT | 27 | 0.011180124223602485 |
| REVIEW | PAID_WITHOUT_DATE | 22 | 0.009109730848861283 |
| REVIEW | CANONICAL_QUALITY:REVIEW_DATE_PAID_CONFLICT | 2 | 0.0008281573498964803 |
| REVIEW | CANONICAL_QUALITY:REVIEW_INVOICE_DATE_CONFLICT | 2 | 0.0008281573498964803 |

## 3. Sensibilité des règles de censure

Recalcul des cibles sur plusieurs clôtures pour démontrer le comportement de la censure (critère T3).

| cutoff | n_target_rows | n_CANDIDATE | n_CENSORED | n_REVIEW | n_EXCLUDED_LABEL | n_OUT_OF_SCOPE |
|---|---|---|---|---|---|---|
| 2025-09 | 2415 | 1895 | 63 | 52 | 33 | 372 |
| 2026-03 | 2415 | 2111 | 51 | 53 | 33 | 167 |
| 2026-09 | 2415 | 2217 | 112 | 53 | 33 | 0 |

## 4. Validation (critères d'acceptation)

| check | status | detail |
|---|---|---|
| acceptance_t3 | PASS | toutes les contrôles passent |

## 5. Limites et questions ouvertes

- La clôture est un paramètre YYYY-MM explicite ; changer de clôture reconstruit toutes les cibles (aucun historique figé n'est réutilisé).
- Les contradictions (Paid sans date, date < facture, statut inconnu) sont REVIEW/EXCLUDED_LABEL, jamais corrigées par hypothèse (BR-06).
- Aucune ligne Forecast n'entre dans les cibles (BR-03).
- Aucun plafond de durée n'est appliqué (BR-07).
- Aucune modélisation n'est exécutée en T3 ; les données ne sont PAS déclarées prêtes.

- OPEN_DECISION (OD-08): comment identifier avec certitude un avoir appliqué à une facture (lettrage) ?
- OPEN_DECISION (OD-09): les paiements historiques représentent-ils le règlement intégral ?
- OPEN_DECISION (OD-05): quel Deal status autorise la prédiction ?

> **Rappel** : aucune modélisation n'est exécutée en T3. Les données restent non déclarées prêtes tant que les questions ouvertes ne sont pas tranchées.
