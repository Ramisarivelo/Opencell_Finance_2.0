# Intégration Opencell — module Forecast

L’application lit un snapshot Power BI local ou un fichier fourni par l’utilisateur. Elle filtre les événements `Forecast` impayés dont la date prévue est postérieure à la clôture et affiche une baseline historique en mode ombre.

```powershell
cd C:\Projet_Analyse_Survie\projet_opencell\Forecast_delai_reglement
$env:OPENCELL_PROJECT_ROOT = (Get-Location).Path
& C:\Projet_Analyse_Survie\.venv\Scripts\python.exe scripts\run_powerbi_forecast_pipeline.py --cutoff 2026-09-30
streamlit run opencell_integration\app.py
```

Pour rafraîchir Power BI à la demande, ajouter `--refresh`. L’extraction utilise `src/src/powerbi/extraction.py`, ses contrôles de partitions et son manifeste. Une réponse partielle ou un changement de compte avant/après bloque l’écriture du snapshot.

Le statut affiché est expérimental (`ESTIMATED_SHADOW`). Aucun modèle Cox/RSF n’est publié, aucune colonne `Date paid` n’est renseignée et aucun appel d’écriture vers Pennylane n’est effectué. Les scénarios d’un même événement reçoivent la même date.

Tests ciblés :

```powershell
& C:\Projet_Analyse_Survie\.venv\Scripts\python.exe -m pytest -q tests\test_selector_predict.py test_app_pipeline.py opencell_integration\test_integration_pipeline.py
```

