"""Moteur pur de calcul des charges constatées d'avance (CCA).

Le module ne lit aucun fichier et ne dépend pas de Streamlit. Les dates sont
calculées en jours calendaires inclusifs et les montants restent en
``Decimal`` jusqu'à l'arrondi monétaire. Une ligne incomplète retourne des
valeurs calculées à ``None`` afin que la validation métier puisse expliquer
le problème, plutôt que de transformer silencieusement une donnée manquante
en zéro.
"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

import pandas as pd

from .money import round_money, to_decimal
from .parsing import parse_date
from .schema import CCA_FORCE_ENABLED

_PRORATA_QUANTUM = Decimal("0.0001")
_CALCULATED_COLUMNS = (
    "Jours période", "Jours restants", "Prorata", "CCA", "Charge de l'exercice",
)


def _as_date(value: Any, label: str) -> date:
    try:
        parsed = parse_date(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"{label} invalide : {value!r}.") from exc
    if parsed is None:
        raise ValueError(f"{label} obligatoire.")
    return parsed


def period_days(debut: Any, fin: Any) -> int:
    """Retourne la durée calendaire inclusive de la période.

    Une période inversée est invalidée par ``ValueError``. Le moteur de ligne
    intercepte cette erreur et laisse les valeurs calculées à ``None``.
    """
    start = _as_date(debut, "Date début")
    end = _as_date(fin, "Date fin")
    days = (end - start).days + 1
    if days <= 0:
        raise ValueError("La date de fin doit être postérieure ou égale à la date de début.")
    return days


def remaining_days(debut: Any, fin: Any, cloture: Any) -> int:
    """Retourne les jours de période restant après la clôture.

    La borne est inclusive côté date de fin et exclusive côté clôture :
    ``fin - clôture``. Une période entièrement future conserve toute sa
    durée ; une période terminée ne conserve aucun jour.
    """
    start = _as_date(debut, "Date début")
    end = _as_date(fin, "Date fin")
    closing = _as_date(cloture, "Date de clôture")
    total = (end - start).days + 1
    if total <= 0:
        raise ValueError("La date de fin doit être postérieure ou égale à la date de début.")
    if closing < start:
        return total
    if closing >= end:
        return 0
    return (end - closing).days


def _empty_result() -> dict[str, Any]:
    return {
        "jours_periode": None,
        "jours_restants": None,
        "prorata": None,
        "cca_calcule": None,
        "cca": None,
        "charge": None,
    }


def _config_value(config: Any, name: str, default: Any) -> Any:
    if config is None:
        return default
    if isinstance(config, Mapping):
        return config.get(name, default)
    return getattr(config, name, default)


def compute_row(row: Mapping[str, Any], date_cloture: Any, config: Any = None) -> dict[str, Any]:
    """Calcule une ligne CCA sans modifier la ligne source.

    ``CCA forcé`` est utilisé uniquement lorsqu'il est renseigné et que le
    forçage est activé dans la configuration. Le montant calculé reste
    disponible dans ``cca_calcule`` pour la traçabilité et la validation.
    """
    result = _empty_result()
    try:
        amount = to_decimal(row.get("Montant HT"))
        if amount is None:
            return result
        days = period_days(row.get("Date début"), row.get("Date fin"))
        rest = remaining_days(row.get("Date début"), row.get("Date fin"), date_cloture)
        ratio = (Decimal(rest) / Decimal(days)).quantize(_PRORATA_QUANTUM, rounding=ROUND_HALF_UP)
        calculated = round_money(amount * Decimal(rest) / Decimal(days))
        forced_raw = row.get("CCA forcé")
        force_enabled = bool(_config_value(config, "force_enabled", CCA_FORCE_ENABLED))
        forced = to_decimal(forced_raw) if force_enabled else None
        cca = forced if forced is not None else calculated
        charge = round_money(amount - cca)
        result.update({
            "jours_periode": days,
            "jours_restants": rest,
            "prorata": ratio,
            "cca_calcule": calculated,
            "cca": round_money(cca),
            "charge": charge,
        })
    except (TypeError, ValueError, ArithmeticError):
        return _empty_result()
    return result


def apply_cca(frame: pd.DataFrame, date_cloture: Any, config: Any = None) -> pd.DataFrame:
    """Recalcule les colonnes CCA de toutes les lignes, de façon idempotente."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour les calculs CCA.")
    _as_date(date_cloture, "Date de clôture")
    result = frame.copy(deep=True)
    for column in _CALCULATED_COLUMNS:
        if column not in result.columns:
            result[column] = pd.Series([None] * len(result), index=result.index, dtype="object")
        else:
            result[column] = result[column].astype(object)
    for index, row in result.iterrows():
        values = compute_row(row.to_dict(), date_cloture, config)
        result.at[index, "Jours période"] = values["jours_periode"]
        result.at[index, "Jours restants"] = values["jours_restants"]
        result.at[index, "Prorata"] = values["prorata"]
        result.at[index, "CCA"] = values["cca"]
        result.at[index, "Charge de l'exercice"] = values["charge"]
    return result


def _sum_column(frame: pd.DataFrame, column: str) -> Decimal:
    total = Decimal("0")
    if column not in frame.columns:
        return Decimal("0.00")
    for value in frame[column].tolist():
        try:
            amount = to_decimal(value)
        except ValueError:
            continue
        if amount is not None:
            total += amount
    return round_money(total)


def compute_totals(frame: pd.DataFrame) -> dict[str, Decimal | bool]:
    """Calcule les totaux sur toutes les lignes et contrôle HT = CCA + charge."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour les totaux CCA.")
    total_ht = _sum_column(frame, "Montant HT")
    total_cca = _sum_column(frame, "CCA")
    total_charge = _sum_column(frame, "Charge de l'exercice")
    return {
        "total_ht": total_ht,
        "total_cca": total_cca,
        "total_charge": total_charge,
        "coherent": total_ht == round_money(total_cca + total_charge),
    }

