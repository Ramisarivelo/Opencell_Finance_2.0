"""Comparaison des lignes affectées par une proposition, sans sauvegarde."""
from decimal import Decimal
import pandas as pd

from .calculations import calculate_mrr

METRICS = {"MRR mensuel": "mrr", "New": "new_mrr", "Upsell": "upsell",
           "Downsell": "downsell", "Churn": "churn"}
KEYS = ["Scénario", "Mois", "Indicateur"]
AMOUNTS = ["Précédent (€)", "Proposé (€)", "Écart (€)"]
DETAIL_COLUMNS = KEYS + ["Client", "Projet (code)", "Produit", "Statut",
                         "Fréquence précédente", "Fréquence proposée"] + AMOUNTS


def compare_mrr(before, after):
    """Compare aussi le mois compensatoire et les changements de fréquence.

    Une ligne absente contribue zéro au total ; un montant manquant invalide
    la comparaison et n'est jamais transformé en zéro.
    """
    before, after = list(before), list(after)
    results = [calculate_mrr(rows) if rows else None for rows in (before, after)]
    issues = [issue for result in results if result for issue in result.blocking_issues]
    detail = pd.DataFrame(columns=DETAIL_COLUMNS)
    summary = pd.DataFrame(columns=KEYS + AMOUNTS)
    if issues:
        return summary, detail, issues
    old, new = [{row.key: row for row in result.rows} if result else {} for result in results]
    records = []
    for key in sorted(old.keys() | new.keys()):
        a, b = old.get(key), new.get(key)
        if a == b:
            continue
        for label, attr in METRICS.items():
            previous = getattr(a, attr) if a else Decimal(0)
            proposed = getattr(b, attr) if b else Decimal(0)
            records.append(dict(zip(DETAIL_COLUMNS, [key[0], key[4], label, key[1], key[2], key[3],
                "Ajoutée" if a is None else "Retirée" if b is None else "Modifiée / recalculée",
                a.frequency if a else None, b.frequency if b else None,
                previous, proposed, proposed - previous])))
    if records:
        detail = pd.DataFrame(records, columns=DETAIL_COLUMNS)
        summary = detail.groupby(KEYS, as_index=False)[AMOUNTS].sum()
    return summary, detail, []


def comparison_scope(detail, scenario, period, metric=None):
    selected = detail.loc[(detail["Scénario"] == scenario) & (detail["Mois"] == period)]
    if metric is not None:
        selected = selected.loc[selected["Indicateur"] == metric]
    return selected.copy()
