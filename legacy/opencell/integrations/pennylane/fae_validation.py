"""Validation et quarantaine explicites des lignes FAE."""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable, Mapping

from opencell.cutoff.parsing import parse_date


DEFAULT_FAE_ACCOUNTS = frozenset({"706", "7069"})


@dataclass(frozen=True)
class FaeValidationResult:
    rows: tuple[dict[str, Any], ...]
    publishable_rows: tuple[dict[str, Any], ...]
    quarantine_rows: tuple[dict[str, Any], ...]
    excluded_rows: tuple[dict[str, Any], ...]
    counts: dict[str, int]
    export_allowed: bool


def _amount(value: Any) -> Decimal | None:
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value).replace(" ", "").replace(",", "."))
    except (InvalidOperation, ValueError):
        return None


def validate_fae_lines(rows: Iterable[Mapping[str, Any]], *, allowed_accounts: set[str] | None = None,
                       balance_ok: bool = True) -> FaeValidationResult:
    """Attribue un statut structuré sans supprimer les lignes rejetées."""
    allowed = {str(x).strip() for x in (allowed_accounts or DEFAULT_FAE_ACCOUNTS)}
    result: list[dict[str, Any]] = []
    publishable: list[dict[str, Any]] = []
    quarantine: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        reasons: list[dict[str, str]] = []
        reconciliation = str(item.get("FAE_Reconciliation_Status", "")).strip()
        if reconciliation == "already_invoiced":
            item.update({"FAE_Status": "excluded", "FAE_Status_Reasons": [{"code": "ALREADY_INVOICED", "severity": "info"}]})
            excluded.append(item); result.append(item); continue
        if reconciliation != "confirmed_not_invoiced":
            reasons.append({"code": "BILLING_NOT_PROVEN", "severity": "blocking"})
        amount = _amount(item.get("FAE_Amount_HT", item.get("Montant HT")))
        if amount is None:
            reasons.append({"code": "AMOUNT_MISSING_OR_INVALID", "severity": "blocking"})
        elif amount <= 0:
            reasons.append({"code": "AMOUNT_NOT_POSITIVE", "severity": "blocking"})
        account = str(item.get("FAE_Account", item.get("Compte", "")) or "").strip()
        if account not in allowed:
            reasons.append({"code": "ACCOUNT_UNKNOWN", "severity": "blocking"})
        raw_date = item.get("FAE_Date", item.get("Date"))
        try:
            parsed_date = parse_date(raw_date)
        except (TypeError, ValueError):
            parsed_date = None
        if parsed_date is None:
            reasons.append({"code": "DATE_INVALID", "severity": "blocking"})
        period_status = item.get("FAE_Period_Status")
        if period_status in {"ambiguous", "quarantine", "invalid"}:
            reasons.append({"code": "PERIOD_AMBIGUOUS", "severity": "blocking"})
        if reasons:
            item.update({"FAE_Status": "quarantine", "FAE_Status_Reasons": reasons})
            quarantine.append(item)
        elif not balance_ok:
            item.update({"FAE_Status": "eligible", "FAE_Status_Reasons": [{"code": "JOURNAL_UNBALANCED", "severity": "blocking"}]})
            quarantine.append(item)
        else:
            item.update({"FAE_Status": "publishable", "FAE_Status_Reasons": []})
            publishable.append(item)
        result.append(item)
    counts = {"input": len(result), "publishable": len(publishable), "quarantine": len(quarantine), "excluded": len(excluded)}
    return FaeValidationResult(tuple(result), tuple(publishable), tuple(quarantine), tuple(excluded), counts,
                               bool(balance_ok) and not quarantine)


__all__ = ["DEFAULT_FAE_ACCOUNTS", "FaeValidationResult", "validate_fae_lines"]
