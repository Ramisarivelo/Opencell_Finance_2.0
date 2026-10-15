"""Calculs financiers de la FAE, sans dépendance à l'interface.

Les montants sont convertis en ``Decimal`` avant toute opération et arrondis
à deux décimales selon ``ROUND_HALF_UP``. Les colonnes personnalisées d'une
grille FAE sont recopiées sans être modifiées.
"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal
from typing import Any

import pandas as pd

from .money import MONEY_QUANTUM, round_money, to_decimal
from .referentiel import DEFAULT_UNKNOWN_CLIENT_VAT, vat_rate_for

_MISSING_DATES = {"", "non connu", "inconnu", "n/a", "na", "none", "null"}
_ELIGIBLE_STATUSES = {"eligible", "eligible_sans_date", "valide", "valide_avertissement"}


def _rate(value: Any) -> Decimal | None:
    if value is None:
        return None
    try:
        missing = pd.isna(value)
        if not hasattr(missing, "__len__") and bool(missing):
            return None
    except (TypeError, ValueError):
        pass
    text = str(value).strip()
    if not text:
        return None
    percent = text.endswith("%")
    decimal = to_decimal(text.rstrip("%"))
    if decimal is None:
        return None
    if percent or decimal > 1:
        decimal /= Decimal("100")
    if not Decimal("0") <= decimal <= Decimal("1"):
        raise ValueError(f"Taux de TVA hors de 0 à 100 % : {value!r}.")
    return decimal


def compute_row(row: Mapping[str, Any], referentiel: Mapping[str, Decimal]) -> dict[str, Any]:
    """Calcule TVA et TTC pour une ligne sans modifier la ligne d'origine."""
    result = dict(row)
    amount = to_decimal(result.get("Montant HT"))
    entered_rate = _rate(result.get("TVA %"))
    # Les fichiers entrants peuvent contenir de nouveaux clients. Quand aucun
    # taux manuel n'est fourni et que le client n'est pas encore référencé,
    # appliquer la TVA française par défaut ; le taux reste éditable dans la
    # grille via la colonne « TVA % ».
    rate = entered_rate if entered_rate is not None else vat_rate_for(result.get("Client"), referentiel)
    if rate is None:
        rate = DEFAULT_UNKNOWN_CLIENT_VAT
    result["TVA %"] = rate
    if amount is None or rate is None:
        result["TVA"] = None
        result["TTC"] = None
        return result
    vat = round_money(amount * rate)
    result["TVA"] = vat
    result["TTC"] = amount + vat
    return result


def apply_computations(frame: pd.DataFrame, referentiel: Mapping[str, Decimal]) -> pd.DataFrame:
    """Recalcule TVA/TTC pour toutes les lignes, de manière idempotente."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour les calculs FAE.")
    result = frame.copy(deep=True)
    for column in ("TVA %", "TVA", "TTC"):
        if column not in result.columns:
            result[column] = pd.Series([None] * len(result), index=result.index, dtype="object")
        else:
            # Les Decimal restent dans une colonne objet, jamais dans une colonne float.
            result[column] = result[column].astype(object)
    for index, row in result.iterrows():
        computed = compute_row(row.to_dict(), referentiel)
        for column in ("TVA %", "TVA", "TTC"):
            result.at[index, column] = computed[column]
    return result


def _sum_column(frame: pd.DataFrame, column: str) -> Decimal:
    if column not in frame.columns:
        return Decimal("0.00")
    total = Decimal("0")
    for value in frame[column].tolist():
        decimal = to_decimal(value)
        if decimal is not None:
            total += decimal
    return round_money(total)


def compute_totals(frame: pd.DataFrame, only_eligible: bool = False) -> dict[str, Decimal]:
    """Additionne les montants sur toutes les lignes, sans plage Excel fixe.

    ``only_eligible=True`` attend une colonne de statut produite par la
    validation future (``eligibility``, ``Éligibilité`` ou ``Statut``) et ne
    retient que les valeurs éligibles. Sans cette colonne, l'appel est refusé
    explicitement afin d'éviter un filtrage silencieux.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour les totaux FAE.")
    selected = frame
    if only_eligible:
        status_column = next((c for c in ("eligibility", "Éligibilité", "Eligibility", "Statut") if c in frame.columns), None)
        if status_column is None:
            raise ValueError("La colonne de statut est nécessaire pour calculer le total éligible.")
        statuses = frame[status_column].astype("string").str.casefold()
        selected = frame[statuses.isin(_ELIGIBLE_STATUSES)]
    return {"total_ht": _sum_column(selected, "Montant HT"),
            "total_tva": _sum_column(selected, "TVA"),
            "total_ttc": _sum_column(selected, "TTC")}


def _date(value: Any) -> date | None:
    if value is None:
        return None
    try:
        missing = pd.isna(value)
        if not hasattr(missing, "__len__") and bool(missing):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value).strip()
    if text.casefold() in _MISSING_DATES:
        return None
    parsed = pd.to_datetime(text, errors="coerce", dayfirst=not text[:4].isdigit())
    if pd.isna(parsed):
        raise ValueError(f"Date de facturation illisible : {value!r}.")
    return parsed.date()


def eligibility(row: Mapping[str, Any], date_cloture: date | datetime | str) -> str:
    """Classe une ligne par rapport à la date de clôture comptable."""
    cutoff = _date(date_cloture)
    if cutoff is None:
        raise ValueError("La date de clôture est obligatoire.")
    invoice_date = _date(row.get("Date facturation anticipée"))
    if invoice_date is None:
        return "eligible_sans_date"
    return "eligible" if invoice_date > cutoff else "exclue"








