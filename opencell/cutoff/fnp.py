"""Calculs FNP purs : expressions, montants et totaux, sans fichier ni UI.

La colonne normalisée « Taux TVA (%) » contient des points de pourcentage
(0,5 signifie 0,5 %, et non 50 %). Le parsing des fractions Excel relève de
l'import. Une expression invalide ne retombe jamais sur un ancien montant.
"""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal, DecimalException
from typing import Any

import pandas as pd

from .expression import safe_eval
from .money import round_money, to_decimal
from .parsing import parse_date
from .schema import FnpConfig


def _missing(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not value.strip()) or bool(pd.isna(value))


def _option(config: Any, name: str) -> Any:
    if name == "force_vat" and config is not None:
        if isinstance(config, Mapping) and "force_enabled" in config:
            return config["force_enabled"]
        if hasattr(config, "force_enabled"):
            return config.force_enabled
    default = getattr(FnpConfig(), name)
    return config.get(name, default) if isinstance(config, Mapping) else getattr(config, name, default)


def resolve_ht(ligne: Mapping[str, Any], date_cloture: Any, config: Any = None):
    """Retourne le HT arrondi et une erreur explicite si sa résolution échoue."""
    try:
        expression = ligne.get("Calcul HT")
        if not _missing(expression) and _option(config, "calculate_ht"):
            closing = parse_date(date_cloture)
            if closing is None:
                raise ValueError("La date de clôture est obligatoire pour Calcul HT.")
            amount = safe_eval(expression, {"MOIS": closing.month})
        else:
            amount = to_decimal(ligne.get("Montant HT"))
        return (None if amount is None else round_money(amount)), None
    except (ValueError, TypeError, DecimalException, OverflowError) as exc:
        return None, f"Calcul HT : {exc}"


def vat_rate_fraction(ligne: Mapping[str, Any]) -> Decimal | None:
    """Convertit le taux normalisé en ratio ; un taux invalide est explicite."""
    rate = to_decimal(ligne.get("Taux TVA (%)"))
    if rate is not None and not Decimal("0") <= rate <= Decimal("100"):
        raise ValueError("Le taux TVA doit être compris entre 0 et 100 %.")
    return None if rate is None else rate / Decimal("100")


def compute_row(ligne: Mapping[str, Any], date_cloture: Any, config: Any = None) -> dict[str, Any]:
    """Calcule une ligne ; les données incomplètes ne deviennent pas des zéros.

    Les règles de validation (HT négatif, note de forçage, comptes) relèvent
    de la tâche 4. Une TVA forcée égale à zéro est bien une valeur renseignée.
    """
    result = dict(ht=None, tva_calculee=None, tva=None, ttc=None, erreur_calcul=None)
    ht, error = resolve_ht(ligne, date_cloture, config)
    result["erreur_calcul"] = error
    if error:
        return result
    try:
        rate = vat_rate_fraction(ligne)
        if ht is None or rate is None:
            return result
        calculated = round_money(ht * rate)
        forced = to_decimal(ligne.get("TVA forcée")) if _option(config, "force_vat") else None
        retained = calculated if forced is None else round_money(forced)
        result.update(ht=ht, tva_calculee=calculated, tva=retained, ttc=round_money(ht + retained))
    except (ValueError, TypeError, DecimalException) as exc:
        result["erreur_calcul"] = f"Calcul TVA : {exc}"
    return result


def apply_fnp(df: pd.DataFrame, date_cloture: Any, config: Any = None) -> pd.DataFrame:
    """Recalcule une copie, préserve index/colonnes personnalisées et source.

    Les erreurs restent accessibles dans attrs, indexées par position, et
    via compute_row. Une expression invalide efface le HT périmé ; une saisie
    HT illisible est conservée pour permettre sa correction.
    """
    result = df.copy(deep=True)
    amounts, taxes, totals, errors = [], [], [], []
    for _, row in df.iterrows():
        ht, error = resolve_ht(row, date_cloture, config)
        calculated = compute_row(row, date_cloture, config)
        expression_active = not _missing(row.get("Calcul HT")) and _option(config, "calculate_ht")
        amounts.append(ht if expression_active or not error else row.get("Montant HT"))
        taxes.append(calculated["tva"])
        totals.append(calculated["ttc"])
        errors.append(calculated["erreur_calcul"])
    for column, values in (("Montant HT", amounts), ("TVA", taxes), ("TTC", totals)):
        result[column] = pd.array(values, dtype=object)
    result.attrs["fnp_calculation_errors"] = errors
    return result


def _equal(left: Any, right: Any, *, numeric: bool = False) -> bool:
    if _missing(left) or _missing(right):
        return _missing(left) and _missing(right)
    if numeric:
        try:
            return to_decimal(left) == to_decimal(right)
        except ValueError:
            pass
    return bool(left == right)


def resolve_ht_priority(source_precedente: pd.DataFrame, edites: pd.DataFrame) -> pd.DataFrame:
    """Une modification du HT seul désactive l'expression de la même ligne."""
    if not source_precedente.index.is_unique or not edites.index.is_unique:
        raise ValueError("La priorité HT nécessite des index de lignes uniques.")
    result = edites.copy(deep=True)
    for index in result.index.intersection(source_precedente.index):
        old, new = source_precedente.loc[index], result.loc[index]
        expression = new.get("Calcul HT")
        if (not _missing(expression)
                and _equal(expression, old.get("Calcul HT"))
                and not _equal(new.get("Montant HT"), old.get("Montant HT"), numeric=True)):
            result.at[index, "Calcul HT"] = ""
    return result


def compute_totals(df: pd.DataFrame) -> dict[str, Any]:
    """Somme toutes les lignes sans filtrage ; seuls les montants vides sont ignorés."""
    totals = {}
    for column, key in (("Montant HT", "total_ht"), ("TVA", "total_tva"), ("TTC", "total_ttc")):
        values = df[column] if column in df else ()
        totals[key] = round_money(sum((to_decimal(v) or Decimal("0") for v in values), Decimal("0")))
    totals["coherent"] = totals["total_ttc"] == totals["total_ht"] + totals["total_tva"]
    return totals
