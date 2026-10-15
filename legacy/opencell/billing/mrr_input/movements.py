"""Consultation des mouvements recalculés, sans mutation des saisies."""
import pandas as pd

from .calculations import calculate_mrr

MOVEMENTS = {"New": "new_mrr", "Upsell": "upsell", "Downsell": "downsell", "Churn": "churn"}
COLUMNS = ["Scénario", "Client", "Projet (code)", "Produit", "Mouvement", "Mois",
           "Année", "Montant (€)", "MRR précédent (€)", "MRR après (€)"]


def movement_report(rows):
    """Retourne les événements non nuls ; un calcul invalide n'est pas publié.

    New désigne le démarrage/reprise d'une série projet-produit, pas
    nécessairement l'arrivée d'un nouveau client dans l'entreprise.
    """
    rows = list(rows)
    if not rows:
        return pd.DataFrame(columns=COLUMNS), []
    result = calculate_mrr(rows)
    if result.blocking_issues:
        return pd.DataFrame(columns=COLUMNS), result.issues
    records = []
    for row in result.rows:
        for label, attribute in MOVEMENTS.items():
            amount = getattr(row, attribute)
            if amount == 0:
                continue
            records.append({"Scénario": row.scenario, "Client": row.client,
                            "Projet (code)": row.project_code, "Produit": row.product,
                            "Mouvement": label, "Mois": row.period, "Année": row.period.year,
                            "Montant (€)": amount, "MRR précédent (€)": row.previous_mrr,
                            "MRR après (€)": row.mrr})
    return (pd.DataFrame(records, columns=COLUMNS)
            .sort_values(["Mois", "Scénario", "Client", "Projet (code)", "Produit"])
            .reset_index(drop=True)), result.issues
