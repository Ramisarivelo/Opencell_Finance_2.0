"""Calculs purs et reproductibles des colonnes calculées G:P."""
from __future__ import annotations
from datetime import date
from decimal import Decimal
from typing import Iterable
from .schema import (CENT, CalculationIssue, CalculationResult,
                     MRRCalculatedRow, MRRInputRow, OpeningConvention, as_rows)

def _q(value: Decimal) -> Decimal:
    return value.quantize(CENT)

def _next_month(period: date) -> date:
    return date(period.year + (period.month == 12), 1 if period.month == 12 else period.month + 1, 1)

def _calculate_series(series: list[MRRInputRow], result: CalculationResult,
                      convention: OpeningConvention) -> None:
    series.sort(key=lambda row: row.period)
    previous_period = None
    previous_mrr = None
    for row in series:
        key = row.series_key
        if row.mrr is None:
            result.issues.append(CalculationIssue("MISSING_MRR", "MRR vide : renseigner une valeur ou déclarer explicitement zéro.", key=key, period=row.period))
            previous_period = row.period
            continue
        if row.mrr < 0:
            result.issues.append(CalculationIssue("NEGATIVE_MRR", "Le MRR doit être positif ou nul.", key=key, period=row.period))
        if previous_period is not None:
            expected = _next_month(previous_period)
            if row.period == previous_period:
                result.issues.append(CalculationIssue("DUPLICATE_PERIOD", "Deux valeurs existent pour la même série et le même mois.", key=key, period=row.period))
            elif row.period != expected:
                result.issues.append(CalculationIssue("MISSING_PERIOD", f"Mois manquant entre {previous_period:%m/%Y} et {row.period:%m/%Y}.", key=key, period=row.period))
        if previous_mrr is None:
            if row.opening_mrr is not None:
                previous_mrr = row.opening_mrr
            elif convention is OpeningConvention.REFERENCE:
                previous_mrr = row.mrr
            else:
                previous_mrr = Decimal("0.00")
        current = row.mrr
        carry = min(current, previous_mrr) if current > 0 and previous_mrr > 0 else Decimal("0")
        new = current if previous_mrr == 0 and current > 0 else Decimal("0")
        upsell = current - previous_mrr if previous_mrr > 0 and current > previous_mrr else Decimal("0")
        downsell = current - previous_mrr if 0 < current < previous_mrr else Decimal("0")
        churn = -previous_mrr if previous_mrr > 0 and current == 0 else Decimal("0")
        bridge_gap = _q(previous_mrr + new + upsell + downsell + churn - current)
        identity_gap = _q(carry + new + upsell - current)
        result.rows.append(MRRCalculatedRow(row.scenario, row.client, row.project_code, row.product,
                                            row.frequency, row.period, _q(current), _q(previous_mrr),
                                            _q(carry), _q(new), _q(upsell), _q(downsell), _q(churn),
                                            bridge_gap, identity_gap))
        previous_mrr = current
        previous_period = row.period

def calculate_mrr(values: Iterable[MRRInputRow | dict], *,
                  opening_convention: OpeningConvention = OpeningConvention.NEW_CONTRACT) -> CalculationResult:
    """Calcule les mouvements à partir des montants mensuels A:F."""
    result = CalculationResult()
    try:
        rows = as_rows(values)
    except (TypeError, ValueError) as exc:
        result.issues.append(CalculationIssue("INVALID_INPUT", str(exc)))
        return result
    if not rows:
        result.issues.append(CalculationIssue("EMPTY_MRR", "Aucune ligne MRR fournie."))
        return result
    groups = {}
    frequencies = {}
    for row in rows:
        if not row.scenario:
            result.issues.append(CalculationIssue("MISSING_SCENARIO", "Scénario obligatoire."))
        if not row.client or not row.project_code or not row.product:
            result.issues.append(CalculationIssue("MISSING_IDENTITY", "Client, projet et produit sont obligatoires.", key=row.series_key))
        if row.frequency not in {"Monthly", "Annual", "Semi-annual", "Quarterly"}:
            result.issues.append(CalculationIssue("INVALID_FREQUENCY", "Fréquence Monthly, Annual, Semi-annual ou Quarterly attendue.", key=row.series_key, period=row.period))
        groups.setdefault(row.series_key, []).append(row)
        frequencies.setdefault(row.series_key, set()).add(row.frequency)
    for key, values_for_key in groups.items():
        if len(frequencies[key]) > 1:
            result.issues.append(CalculationIssue("INCONSISTENT_FREQUENCY", "La fréquence varie dans une même série MRR.", key=key))
        _calculate_series(values_for_key, result, opening_convention)
    return result
