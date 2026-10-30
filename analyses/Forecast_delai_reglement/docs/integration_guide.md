# Guide d'intégration

L'application `opencell_integration/app.py` demande une clôture, charge
`data/raw/powerbi/Fact_Revenue.parquet` ou un fichier utilisateur, affiche l'aperçu,
filtre les événements Forecast/Unpaid futurs et exporte `opencell_predictions.xlsx`.
Le bundle de production doit être validé avant de remplacer le statut de revue
par `ESTIMATED`.

