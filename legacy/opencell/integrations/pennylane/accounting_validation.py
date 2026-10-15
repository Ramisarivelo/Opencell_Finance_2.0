"""Contrôles comptables locaux avant génération ou publication.

Le module est volontairement indépendant des appels Pennylane : il reçoit un
DataFrame de lignes comptables et retourne les blocages explicites.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Iterable

import pandas as pd


CENT = Decimal("0.01")
_ALIASES = {
    "date": ("Date", "Date écriture", "Date facture", "date"),
    "journal": ("Code journal", "Journal", "journal_code", "journal"),
    "account": ("Numéro de compte", "N° compte", "Compte", "account_number", "account"),
    "debit": ("Débit", "Debit", "debit"),
    "credit": ("Crédit", "Credit", "credit"),
    "currency": ("Devise", "Currency", "currency", "currency_code"),
    "vat": ("TVA", "TVA %", "Taux TVA (%)", "vat_rate", "tax_rate"),
}


@dataclass(frozen=True)
class AccountingIssue:
    code: str
    message: str
    line: int | None = None
    field: str | None = None
    blocking: bool = True


@dataclass(frozen=True)
class AccountingValidationResult:
    valid: bool
    issues: tuple[AccountingIssue, ...]
    total_debit: Decimal
    total_credit: Decimal
    difference: Decimal

    @property
    def has_blocking(self) -> bool:
        return any(issue.blocking for issue in self.issues)


def _column(frame: pd.DataFrame, name: str) -> str | None:
    return next((candidate for candidate in _ALIASES[name] if candidate in frame.columns), None)


def _amount(value: object) -> Decimal | None:
    if value is None or value is pd.NA or (isinstance(value, float) and pd.isna(value)):
        return None
    text = str(value).strip().replace(" ", "")
    if not text:
        return None
    if "," in text and "." in text:
        text = text.replace(".", "").replace(",", ".")
    else:
        text = text.replace(",", ".")
    try:
        return Decimal(text)
    except (InvalidOperation, ValueError):
        return None


def _date(value: object) -> pd.Timestamp | None:
    if value is None or value is pd.NA or (isinstance(value, float) and pd.isna(value)):
        return None
    parsed = pd.to_datetime(value, errors="coerce", dayfirst=True)
    return None if pd.isna(parsed) else pd.Timestamp(parsed).normalize()


def validate_accounting_grid(
    frame: pd.DataFrame,
    closing_date: date,
    *,
    allowed_accounts: Iterable[str] | None = None,
    required_currency: str = "EUR",
    vat_required: bool = False,
    expected_vat_rate: Decimal | float = Decimal("20"),
) -> AccountingValidationResult:
    """Contrôle une grille comptable et arrondit les totaux au centime.

    La grille doit contenir les colonnes date, journal, compte, débit, crédit et
    devise. Les erreurs de structure sont bloquantes et aucune ligne n'est
    supprimée ou corrigée automatiquement.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("frame doit être un DataFrame.")
    if not isinstance(closing_date, date):
        raise TypeError("closing_date doit être une date.")
    issues: list[AccountingIssue] = []
    columns = {name: _column(frame, name) for name in _ALIASES}
    for name in ("date", "journal", "account", "debit", "credit", "currency"):
        if columns[name] is None:
            issues.append(AccountingIssue("MISSING_COLUMN", f"Colonne obligatoire absente : {name}.", field=name))
    if issues:
        return AccountingValidationResult(False, tuple(issues), Decimal("0.00"), Decimal("0.00"), Decimal("0.00"))

    allowed = {str(value).strip() for value in (allowed_accounts or ()) if str(value).strip()}
    debit_total = Decimal("0")
    credit_total = Decimal("0")
    seen: set[tuple[str, ...]] = set()
    for position, (_, row) in enumerate(frame.iterrows(), start=1):
        line = position
        parsed_date = _date(row[columns["date"]])
        if parsed_date is None:
            issues.append(AccountingIssue("INVALID_DATE", "Date comptable invalide ou absente.", line, columns["date"]))
        elif (parsed_date.year, parsed_date.month) != (closing_date.year, closing_date.month):
            issues.append(AccountingIssue("PERIOD_MISMATCH", f"Date hors période de clôture {closing_date:%m/%Y}.", line, columns["date"]))
        if str(row[columns["journal"]]).strip() in {"", "nan", "<NA>"}:
            issues.append(AccountingIssue("MISSING_JOURNAL", "Journal comptable absent.", line, columns["journal"]))
        account = str(row[columns["account"]]).strip()
        if account in {"", "nan", "<NA>"}:
            issues.append(AccountingIssue("MISSING_ACCOUNT", "Compte comptable absent.", line, columns["account"]))
        elif allowed and account not in allowed:
            issues.append(AccountingIssue("ACCOUNT_NOT_ALLOWED", f"Compte {account} non autorisé pour ce module.", line, columns["account"]))
        debit = _amount(row[columns["debit"]])
        credit = _amount(row[columns["credit"]])
        if debit is None:
            issues.append(AccountingIssue("INVALID_DEBIT", "Débit non numérique ou absent.", line, columns["debit"]))
        if credit is None:
            issues.append(AccountingIssue("INVALID_CREDIT", "Crédit non numérique ou absent.", line, columns["credit"]))
        if debit is not None and debit < 0:
            issues.append(AccountingIssue("NEGATIVE_AMOUNT", "Débit négatif interdit.", line, columns["debit"]))
        if credit is not None and credit < 0:
            issues.append(AccountingIssue("NEGATIVE_AMOUNT", "Crédit négatif interdit.", line, columns["credit"]))
        if debit is not None and credit is not None:
            if debit > 0 and credit > 0:
                issues.append(AccountingIssue("DEBIT_CREDIT_BOTH", "Une ligne ne peut pas porter simultanément un débit et un crédit.", line))
            debit_total += debit
            credit_total += credit
        currency = str(row[columns["currency"]]).strip().upper()
        if currency != required_currency.upper():
            issues.append(AccountingIssue("INVALID_CURRENCY", f"Devise {currency or '(vide)'} différente de {required_currency}.", line, columns["currency"]))
        if vat_required:
            vat = _amount(row[columns["vat"]]) if columns["vat"] else None
            if vat is None:
                issues.append(AccountingIssue("MISSING_VAT", "TVA obligatoire absente.", line, columns["vat"]))
            elif vat < 0 or vat > 100:
                issues.append(AccountingIssue("INVALID_VAT", "Taux de TVA hors intervalle 0–100 %.", line, columns["vat"]))
            elif vat != Decimal(str(expected_vat_rate)):
                issues.append(AccountingIssue("VAT_MISMATCH", f"Taux de TVA différent de {expected_vat_rate} %.", line, columns["vat"]))
        key = tuple(str(row.get(column, "")).strip() for column in frame.columns if column not in {"Source", "Ligne fichier"})
        if key in seen:
            issues.append(AccountingIssue("DUPLICATE_LINE", "Ligne comptable dupliquée.", line))
        seen.add(key)
    debit_total = debit_total.quantize(CENT, rounding=ROUND_HALF_UP)
    credit_total = credit_total.quantize(CENT, rounding=ROUND_HALF_UP)
    difference = (debit_total - credit_total).quantize(CENT, rounding=ROUND_HALF_UP)
    if difference != Decimal("0.00"):
        issues.append(AccountingIssue("UNBALANCED_ENTRY", f"Écriture déséquilibrée : écart {difference} €."))
    return AccountingValidationResult(not any(issue.blocking for issue in issues), tuple(issues), debit_total, credit_total, difference)


__all__ = ["AccountingIssue", "AccountingValidationResult", "validate_accounting_grid"]
