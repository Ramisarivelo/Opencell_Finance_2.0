"""Synthèses et contrôles consolidés du MRR Input 3.0."""
from __future__ import annotations

from dataclasses import dataclass
from collections import Counter
from decimal import Decimal
import pandas as pd

from .schema import CalculationIssue, MRRCalculatedRow, MRRInputRow


@dataclass
class SummaryResult:
    monthly: pd.DataFrame
    scenario_totals: pd.DataFrame
    controls: pd.DataFrame
    unavailable: list[str]
    recap: pd.DataFrame


def build_summary(input_rows: list[MRRInputRow], calculated_rows: list[MRRCalculatedRow],
                  *, summary_ref_errors: int = 0, calculation_issues: list[CalculationIssue] | None = None) -> SummaryResult:
    """Reconstruit les stocks et flux depuis les détails, sans recopier Summary."""
    monthly_records = []
    for row in calculated_rows:
        monthly_records.append({"Scénario": row.scenario, "Mois": row.period,
                                "MRR stock": row.mrr, "Carry-over": row.carry_over,
                                "New": row.new_mrr, "Upsell": row.upsell,
                                "Downsell": row.downsell, "Churn": row.churn,
                                "Écart pont": row.bridge_gap, "Écart identité": row.identity_gap,
                                "Observations": 1})
    detail = pd.DataFrame(monthly_records)
    if detail.empty:
        monthly = pd.DataFrame(columns=["Scénario", "Mois", "MRR stock", "Carry-over", "New", "Upsell", "Downsell", "Churn", "Écart pont", "Écart identité", "Observations"])
        totals = pd.DataFrame(columns=["Scénario", "Dernier mois", "MRR stock final", "New cumulé", "Upsell cumulé", "Downsell cumulé", "Churn cumulé"])
    else:
        monthly = (detail.groupby(["Scénario", "Mois"], as_index=False)
                   .agg({"MRR stock": "sum", "Carry-over": "sum", "New": "sum",
                         "Upsell": "sum", "Downsell": "sum", "Churn": "sum",
                         "Écart pont": "sum", "Écart identité": "sum", "Observations": "sum"})
                   .sort_values(["Scénario", "Mois"]))
        totals = []
        for scenario, group in monthly.groupby("Scénario", sort=False):
            last = group.iloc[-1]
            totals.append({"Scénario": scenario, "Dernier mois": last["Mois"],
                           "MRR stock final": last["MRR stock"],
                           "New cumulé": group["New"].sum(), "Upsell cumulé": group["Upsell"].sum(),
                           "Downsell cumulé": group["Downsell"].sum(), "Churn cumulé": group["Churn"].sum()})
        totals = pd.DataFrame(totals)
    detail_by_identity = []
    for row in calculated_rows:
        detail_by_identity.append({"Scénario": row.scenario, "Client": row.client,
                                   "Projet (code)": row.project_code, "Produit": row.product,
                                   "Dernier mois": row.period, "MRR final": row.mrr,
                                   "New cumulé": row.new_mrr, "Upsell cumulé": row.upsell,
                                   "Downsell cumulé": row.downsell, "Churn cumulé": row.churn})
    if detail_by_identity:
        identity_frame = pd.DataFrame(detail_by_identity)
        recap = (identity_frame.sort_values("Dernier mois")
                 .groupby(["Scénario", "Client", "Projet (code)", "Produit"], as_index=False)
                 .agg({"Dernier mois": "last", "MRR final": "last", "New cumulé": "sum",
                       "Upsell cumulé": "sum", "Downsell cumulé": "sum", "Churn cumulé": "sum"}))
    else:
        recap = pd.DataFrame(columns=["Scénario", "Client", "Projet (code)", "Produit", "Dernier mois",
                                      "MRR final", "New cumulé", "Upsell cumulé", "Downsell cumulé", "Churn cumulé"])
    controls = []
    keys = []
    for row in input_rows:
        try:
            normalized = row.normalized()
            keys.append((normalized.scenario, normalized.client, normalized.project_code,
                         normalized.product, normalized.period))
        except (TypeError, ValueError):
            controls.append({"Contrôle": "Ligne invalide", "Nombre": 1, "Interprétation": "La ligne n'est pas incluse dans les totaux.", "Action": "Corriger la saisie."})
    duplicate_count = sum(count - 1 for count in Counter(keys).values() if count > 1)
    controls.append({"Contrôle": "Doublons identité/scénario/mois", "Nombre": duplicate_count,
                     "Interprétation": "Un doublon peut fausser les stocks et les flux.", "Action": "Corriger avant validation."})
    issues = calculation_issues or []
    for code, label, action in (("MISSING_PERIOD", "Mois manquants", "Compléter la série sans créer un zéro implicite."),
                                ("MISSING_MRR", "MRR vide", "Renseigner le montant ou maintenir le brouillon."),
                                ("BRIDGE_GAP", "Écart pont non nul", "Vérifier les mouvements."),
                                ("IDENTITY_GAP", "Écart identité non nul", "Vérifier Carry-over, New et Upsell.")):
        count = sum(1 for issue in issues if issue.code == code)
        if code == "BRIDGE_GAP":
            count = max(count, int((monthly["Écart pont"] != 0).sum()) if not monthly.empty else 0)
        if code == "IDENTITY_GAP":
            count = max(count, int((monthly["Écart identité"] != 0).sum()) if not monthly.empty else 0)
        controls.append({"Contrôle": label, "Nombre": count,
                         "Interprétation": "Contrôle satisfaisant." if count == 0 else "Anomalie détectée.", "Action": action})
    unavailable = []
    if summary_ref_errors:
        unavailable.append(f"Summary historique : {summary_ref_errors} référence(s) #REF!, non reprise.")
    unavailable.append("Professional Services : indisponible si aucune ligne source dédiée n'est importée.")
    return SummaryResult(monthly=monthly, scenario_totals=totals,
                         controls=pd.DataFrame(controls), unavailable=unavailable, recap=recap)
