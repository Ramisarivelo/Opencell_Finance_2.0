# Fiche modèle — Opencell paiement

Statut : **non publié par défaut**. T1–T9 ont produit les jeux de travail et les modèles de développement. T10–T12 ajoutent la calibration, la comparaison et l’arbitre ; aucune métrique sur le test final ne doit être utilisée pour choisir une méthode.

La population Forecast est limitée à `Source=Forecast`, statut de paiement `Unpaid`, date de facture prévue strictement postérieure à la clôture et identité événementielle non ambiguë. Les modèles utilisent les historiques Legacy/Pennylane ; les avoirs et conflits restent exclus ou en revue selon leur motif.

La sortie principale est `pred_Date_payment_expected_P50`, accompagnée du délai, des bornes lorsqu’elles sont estimables, de la méthode, du niveau de confiance, de la version, de la clôture et des raisons d’exclusion. `Date paid` n’est jamais renseignée pour Forecast.

La médiane client reste la baseline. Kaplan-Meier, Cox et RSF sont des candidats ; RSF reste un challenger tant qu’un gain stable et reproductible n’est pas démontré. Les snapshots historiques et la disponibilité as-of doivent être confirmés avant publication.
