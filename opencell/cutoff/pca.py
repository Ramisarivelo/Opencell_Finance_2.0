"""Moteur pur de calcul des produits constatés d'avance (PCA).

Ce module ne lit aucun fichier et n'importe pas Streamlit. Toutes les
opérations monétaires utilisent ``Decimal`` ; la seule division intervient
dans le calcul du CA P/L, puis le PCA est obtenu par différence pour garantir
``CA P/L + PCA bilan = Montant HT`` au centime près.
"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

import pandas as pd

from .money import round_money
from .parsing import parse_amount, parse_date

_PRORATA_QUANTUM = Decimal("0.0001")
_CALCULATED = ("Jours", "Prorata", "CA P/L", "PCA bilan")


def _as_date(value: Any, label: str) -> date:
    try:
        parsed = parse_date(value)
    except ValueError as exc:
        raise ValueError(f"{label} invalide : {value!r}.") from exc
    if parsed is None:
        raise ValueError(f"{label} obligatoire.")
    return parsed


def period_days(debut: Any, fin: Any) -> int:
    """Retourne le nombre de jours calendaires, début et fin inclus."""
    start = _as_date(debut, "Date début")
    end = _as_date(fin, "Date fin")
    days = (end - start).days + 1
    if days <= 0:
        raise ValueError("La date de fin doit être postérieure ou égale à la date de début.")
    return days


def elapsed_days(debut: Any, fin: Any, cloture: Any) -> int:
    """Retourne les jours écoulés à la date de clôture, bornés à la période."""
    start = _as_date(debut, "Date début")
    end = _as_date(fin, "Date fin")
    closing = _as_date(cloture, "Date de clôture")
    total = (end - start).days + 1
    if total <= 0:
        raise ValueError("La date de fin doit être postérieure ou égale à la date de début.")
    if closing < start:
        return 0
    if closing >= end:
        return total
    return (closing - start).days + 1


def _empty_result() -> dict[str, Any]:
    return {"jours": None, "ecoules": None, "prorata": None, "ca_pl": None, "pca_bilan": None}


def compute_row(row: Mapping[str, Any], date_cloture: Any) -> dict[str, Any]:
    """Calcule une ligne PCA sans modifier la ligne source.

    Une donnée obligatoire manquante ou invalide rend toutes les valeurs
    calculées ``None`` ; l'erreur sera ensuite présentée par la validation
    métier de la tâche 4.
    """
    result = _empty_result()
    try:
        amount = parse_amount(row.get("Montant HT"))
        if amount is None:
            return result
        jours = period_days(row.get("Date début"), row.get("Date fin"))
        ecoules = elapsed_days(row.get("Date début"), row.get("Date fin"), date_cloture)
        # Une seule division Decimal pour le CA P/L ; aucun flottant Python.
        ca_pl = round_money(amount * Decimal(ecoules) / Decimal(jours))
        pca = amount - ca_pl
        prorata = (Decimal(ecoules) / Decimal(jours)).quantize(_PRORATA_QUANTUM, rounding=ROUND_HALF_UP)
        result.update({"jours": jours, "ecoules": ecoules, "prorata": prorata,
                       "ca_pl": ca_pl, "pca_bilan": pca})
    except (TypeError, ValueError, ArithmeticError):
        # Les valeurs None sont le contrat du moteur pour une ligne invalide.
        return _empty_result()
    return result


def apply_pca(frame: pd.DataFrame, date_cloture: Any) -> pd.DataFrame:
    """Recalcule les colonnes PCA de toutes les lignes, de façon idempotente."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour les calculs PCA.")
    # Valider la clôture même lorsque le DataFrame est vide : une date invalide
    # ne doit pas être masquée par l'absence de lignes.
    _as_date(date_cloture, "Date de clôture")
    result = frame.copy(deep=True)
    for column in _CALCULATED:
        if column not in result.columns:
            result[column] = pd.Series([None] * len(result), index=result.index, dtype="object")
        else:
            result[column] = result[column].astype(object)
    for index, row in result.iterrows():
        computed = compute_row(row.to_dict(), date_cloture)
        result.at[index, "Jours"] = computed["jours"]
        result.at[index, "Prorata"] = computed["prorata"]
        result.at[index, "CA P/L"] = computed["ca_pl"]
        result.at[index, "PCA bilan"] = computed["pca_bilan"]
    return result


def _sum_column(frame: pd.DataFrame, column: str) -> Decimal:
    total = Decimal("0")
    if column not in frame.columns:
        return Decimal("0.00")
    for value in frame[column].tolist():
        try:
            amount = parse_amount(value)
        except ValueError:
            continue
        if amount is not None:
            total += amount
    return round_money(total)


def compute_totals(frame: pd.DataFrame) -> dict[str, Any]:
    """Additionne toutes les lignes et contrôle l'identité HT = CA + PCA."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour les totaux PCA.")
    total_ht = _sum_column(frame, "Montant HT")
    total_ca = _sum_column(frame, "CA P/L")
    total_pca = _sum_column(frame, "PCA bilan")
    return {
        "total_ht": total_ht,
        "total_ca": total_ca,
        "total_pca": total_pca,
        "coherent": total_ht == round_money(total_ca + total_pca),
    }
