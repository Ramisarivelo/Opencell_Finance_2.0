"""Conversions et arrondis monétaires partagés par les modules de cut-off.

Les montants sont conservés en ``Decimal`` jusqu'à l'écriture ou à l'export.
Cette règle évite les écarts introduits par les flottants binaires.
"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any

import pandas as pd

MONEY_QUANTUM = Decimal("0.01")


def to_decimal(value: Any) -> Decimal | None:
    """Convertit une valeur scalaire en ``Decimal`` ou retourne ``None`` si vide."""
    if value is None:
        return None
    if isinstance(value, bool):
        raise ValueError("Une valeur booléenne n'est pas un montant valide.")
    try:
        missing = pd.isna(value)
        if not hasattr(missing, "__len__") and bool(missing):
            return None
    except (TypeError, ValueError):
        pass
    text = str(value).strip().replace("\u202f", "").replace("\u00a0", "").replace(" ", "").replace(",", ".")
    if not text:
        return None
    try:
        result = Decimal(text)
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"Valeur numérique illisible : {value!r}.") from exc
    if not result.is_finite():
        raise ValueError(f"Valeur numérique non finie : {value!r}.")
    return result


def round_money(value: Decimal | int | float | str) -> Decimal:
    """Arrondit un montant au centime avec un arrondi demi-supérieur."""
    decimal = value if isinstance(value, Decimal) else to_decimal(value)
    if decimal is None:
        raise ValueError("Un montant est nécessaire pour l'arrondi.")
    return decimal.quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)
