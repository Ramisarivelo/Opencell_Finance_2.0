"""Branchement des lignes PCA éligibles sur le moteur Decimal existant."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any, Iterable, Mapping

import pandas as pd

from opencell.cutoff.pca import apply_pca, compute_totals

from .pca_filter import apply_pca_filter


@dataclass(frozen=True)
class PcaCalculationResult:
    classified_rows: tuple[dict[str, Any], ...]
    calculated_rows: tuple[dict[str, Any], ...]
    totals: dict[str, Any]
    warnings: tuple[str, ...]


def _normalized_row(row: Mapping[str, Any]) -> dict[str, Any]:
    result = dict(row)
    # Le format normalisé reste prioritaire. amount_excl_tax est accepté comme
    # champ source candidat, mais sa validation métier reste tracée.
    if result.get("Montant HT") in (None, "") and result.get("amount_excl_tax") not in (None, ""):
        result["Montant HT"] = result["amount_excl_tax"]
        result["PCA_Amount_Source_Field"] = "amount_excl_tax"
    if result.get("Date début") in (None, ""):
        result["Date début"] = result.get("PCA_Date_Debut")
    if result.get("Date fin") in (None, ""):
        result["Date fin"] = result.get("PCA_Date_Fin")
    return result


def calculate_pca(rows: Iterable[Mapping[str, Any]], closing_date: date) -> PcaCalculationResult:
    """Filtre puis calcule le PCA à la clôture, sans muter les lignes source."""
    filtered = apply_pca_filter(rows)
    warnings: list[str] = []
    eligible = [_normalized_row(row) for row in filtered.eligible_rows]
    if any(row.get("PCA_Amount_Source_Field") == "amount_excl_tax" for row in eligible):
        warnings.append("Montant HT issu de amount_excl_tax : confirmer le champ Pennylane réel avant publication.")
    frame = pd.DataFrame(eligible)
    if frame.empty:
        return PcaCalculationResult(filtered.all_rows, tuple(), compute_totals(pd.DataFrame(columns=["Montant HT", "CA P/L", "PCA bilan"])), tuple(warnings))
    calculated = apply_pca(frame, closing_date)
    computed_rows = calculated.to_dict("records")
    for row in computed_rows:
        if row.get("Jours") is None or row.get("PCA bilan") is None:
            warnings.append(f"Ligne PCA invalide ou incomplète : {row.get('Source', row.get('id', '?'))}.")
            continue
        prorata = Decimal(str(row["Prorata"]))
        if not Decimal("0") <= prorata <= Decimal("1"):
            raise AssertionError("Le prorata PCA doit être compris entre 0 et 1.")
        amount = Decimal(str(row["Montant HT"]))
        ca = Decimal(str(row["CA P/L"]))
        pca = Decimal(str(row["PCA bilan"]))
        if amount != ca + pca:
            raise AssertionError("L'identité Montant HT = CA P/L + PCA bilan n'est pas respectée.")
    totals = compute_totals(calculated)
    if not totals["coherent"]:
        raise AssertionError("Les totaux PCA ne sont pas cohérents au centime.")
    return PcaCalculationResult(filtered.all_rows, tuple(computed_rows), totals, tuple(warnings))


__all__ = ["PcaCalculationResult", "calculate_pca"]
