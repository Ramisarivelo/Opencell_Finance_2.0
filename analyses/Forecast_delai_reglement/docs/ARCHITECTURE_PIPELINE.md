# Architecture du pipeline Forecast

## Rôles des dossiers

- `src/opencell_payment/` : cœur canonique du domaine (normalisation, grain, cibles, features, modèles, intervalles, sélection et suivi).
- `src/src/powerbi/` : connecteur Power BI conservé pour compatibilité avec les scripts existants. Il réalise l’extraction complète contrôlée et écrit un snapshot Parquet atomique.
- `opencell_integration/` : interface Streamlit et adaptateur applicatif. Elle utilise la baseline historique en mode ombre et ne publie aucune date.
- `scripts/` : orchestration reproductible, dont `run_powerbi_forecast_pipeline.py` et `finalize_t11_t16.py`.
- `data/raw/` : snapshots Power BI immuables.
- `data/t1` à `data/t10` : artefacts versionnés des tâches exécutées.
- `data/t11` à `data/t16` : résultats de finalisation, registre prospectif et porte de publication.
- `data/outputs/forecast_pipeline/` : sorties applicatives expérimentales régénérables.

## Flux d’exécution

1. `src/src/powerbi/extraction.py` interroge Power BI avec des partitions mensuelles, contrôle les comptes avant/après et refuse les réponses partielles.
2. `run_powerbi_forecast_pipeline.py` lit le snapshot, filtre `Source=Forecast`, `Payment status=Unpaid` et `Invoice date > clôture`.
3. `opencell_integration.prediction_adapter` calcule la baseline historique à partir des paiements connus avant la clôture et propage une date unique à toutes les lignes d’un événement.
4. Le résultat est écrit en CSV avec un manifeste. `Date paid` n’est jamais modifiée.
5. T11/T12 comparent les approches sur les blocs de développement et gèlent la référence baseline.
6. T13 prépare l’export Forecast expérimental, T14 reste non estimable sans règle cash approuvée, T15 prépare le registre prospectif et T16 maintient la porte en mode `OMBRE`.

## Règles d’intégration

- aucune donnée manquante n’est inventée ;
- aucun paiement postérieur à la clôture n’entre dans l’historique ;
- les scénarios d’un événement partagent la même estimation ;
- une absence d’historique entraîne un repli documenté ou une revue ;
- le modèle Cox/RSF reste challenger tant que la preuve prospective n’est pas produite ;
- la publication exige une décision de gouvernance et trois clôtures prospectives rapprochées.
