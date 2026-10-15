"""Calculs purs des avoirs à établir (AAE).

L'AAE reprend les mêmes règles de montant, de TVA et d'arrondi que la FAE,
mais sans règle d'éligibilité liée à une date de facturation. Les colonnes
personnalisées et les champs de traçabilité sont conservés sans modification.
"""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

import pandas as pd

from .money import round_money, to_decimal
from .parsing import parse_rate
from .referentiel import vat_rate_for


def compute_row(row: Mapping[str, Any], referentiel: Mapping[str, Decimal]) -> dict[str, Any]:
    """Calcule TVA %/TVA/TTC pour une ligne AAE sans la modifier."""
    result = dict(row)
    amount = to_decimal(result.get("Montant HT"))
    entered = parse_rate(result.get("TVA %"))
    reference = vat_rate_for(result.get("Client"), referentiel)
    # Pour l'AAE, un nouveau client doit fournir son taux dans le fichier ou
    # dans la grille : le guide interdit d'inventer silencieusement une TVA.
    rate = entered if entered is not None else reference
    result["TVA %"] = rate
    if amount is None or rate is None:
        result["TVA"] = None
        result["TTC"] = None
        return result
    vat = round_money(amount * rate)
    result["TVA"] = vat
    result["TTC"] = amount + vat
    return result


def apply_aae(frame: pd.DataFrame, referentiel: Mapping[str, Decimal]) -> pd.DataFrame:
    """Recalcule toutes les lignes AAE, de manière idempotente."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour les calculs AAE.")
    result = frame.copy(deep=True)
    for column in ("TVA %", "TVA", "TTC"):
        if column not in result.columns:
            result[column] = pd.Series([None] * len(result), index=result.index, dtype="object")
        else:
            result[column] = result[column].astype(object)
    for index, row in result.iterrows():
        calculated = compute_row(row.to_dict(), referentiel)
        for column in ("TVA %", "TVA", "TTC"):
            result.at[index, column] = calculated[column]
    return result


def _sum(frame: pd.DataFrame, column: str) -> Decimal:
    total = Decimal("0")
    if column not in frame.columns:
        return total.quantize(Decimal("0.01"))
    for value in frame[column].tolist():
        number = to_decimal(value)
        if number is not None:
            total += number
    return round_money(total)


def compute_totals(frame: pd.DataFrame) -> dict[str, Decimal | bool]:
    """Additionne toutes les lignes et contrôle ``TTC = HT + TVA``."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour les totaux AAE.")
    total_ht = _sum(frame, "Montant HT")
    total_tva = _sum(frame, "TVA")
    total_ttc = _sum(frame, "TTC")
    return {
        "total_ht": total_ht,
        "total_tva": total_tva,
        "total_ttc": total_ttc,
        "coherent": total_ttc == round_money(total_ht + total_tva),
    }

