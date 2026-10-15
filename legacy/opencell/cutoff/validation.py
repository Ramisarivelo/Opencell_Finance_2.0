"""Validation métier des saisies FAE, sans dépendance à Streamlit."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from collections.abc import Mapping
from typing import Any

import pandas as pd

from .fae import eligibility, to_decimal
from .referentiel import normalize_client, vat_rate_for
from .schema import ALLOWED_REVENUE_ACCOUNTS, FAE_COLUMNS


@dataclass(frozen=True)
class ValidationConfig:
    """Paramètres métier modifiables sans modifier les règles de validation."""

    allowed_revenue_accounts: tuple[str, ...] = ALLOWED_REVENUE_ACCOUNTS
    allow_negative_amounts: bool = False


@dataclass
class ValidationResult:
    """Résultat exploitable par l'interface et par le futur journal comptable."""

    problems: list[dict[str, Any]] = field(default_factory=list)
    statuses: pd.Series = field(default_factory=lambda: pd.Series(dtype="string"))
    has_blocking: bool = False

    @property
    def status_by_row(self) -> pd.Series:
        """Alias explicite pour les consommateurs qui préfèrent ce nom."""
        return self.statuses

    @property
    def warnings(self) -> list[dict[str, Any]]:
        return [problem for problem in self.problems if problem["severity"] == "avertissement"]

    @property
    def errors(self) -> list[dict[str, Any]]:
        return [problem for problem in self.problems if problem["severity"] == "bloquant"]


def _config(value: ValidationConfig | Mapping[str, Any] | None) -> ValidationConfig:
    if value is None:
        return ValidationConfig()
    if isinstance(value, ValidationConfig):
        return value
    allowed = value.get("allowed_revenue_accounts", value.get("allowed_accounts", ALLOWED_REVENUE_ACCOUNTS))
    return ValidationConfig(tuple(_account(account) for account in allowed),
                            bool(value.get("allow_negative_amounts", value.get("allow_negative", False))))


def _blank(value: Any) -> bool:
    if value is None:
        return True
    try:
        missing = pd.isna(value)
        if not hasattr(missing, "__len__") and bool(missing):
            return True
    except (TypeError, ValueError):
        pass
    return isinstance(value, str) and not value.strip()


def _text(value: Any) -> str:
    return "" if _blank(value) else str(value).strip()


def _account(value: Any) -> str:
    if _blank(value):
        return ""
    try:
        decimal = to_decimal(value)
        if decimal is not None and decimal == decimal.to_integral_value():
            return str(int(decimal))
    except ValueError:
        pass
    return _text(value)


def _rate(value: Any) -> Decimal | None:
    if _blank(value):
        return None
    text = _text(value)
    percent = text.endswith("%")
    decimal = to_decimal(text.rstrip("%"))
    if decimal is None:
        return None
    if percent or decimal > 1:
        decimal /= Decimal("100")
    if not Decimal("0") <= decimal <= Decimal("1"):
        raise ValueError("taux hors de 0 à 100 %")
    return decimal


def _date(value: Any) -> date | None:
    if _blank(value):
        return None
    if value is pd.NaT:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = _text(value)
    parsed = pd.to_datetime(text, errors="coerce", dayfirst=not text[:4].isdigit())
    if pd.isna(parsed):
        raise ValueError(f"date illisible : {value!r}")
    return parsed.date()


def _problem(line: int, code: str, severity: str, message: str) -> dict[str, Any]:
    return {"line": line, "code": code, "severity": severity, "message": message}


def _row_empty(row: Mapping[str, Any]) -> bool:
    return all(_blank(row.get(column)) for column in row.keys())


def validate_fae(
    frame: pd.DataFrame,
    date_cloture: date | datetime | str,
    referentiel: Mapping[str, Decimal],
    config: ValidationConfig | Mapping[str, Any] | None = None,
) -> ValidationResult:
    """Applique les règles V1 à V12 et retourne un statut par ligne.

    Les numéros de ligne sont relatifs à la grille (la première ligne de
    données vaut 1), indépendamment de l'index pandas. Une ligne vide ajoutée
    par ``st.data_editor`` reçoit le statut ``vide`` et ne produit aucun
    problème.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour la validation FAE.")
    try:
        cutoff = _date(date_cloture)
    except ValueError as exc:
        raise ValueError(f"Date de clôture invalide : {exc}") from exc
    if cutoff is None:
        raise ValueError("La date de clôture est obligatoire.")
    settings = _config(config)
    problems: list[dict[str, Any]] = []
    statuses: list[str] = []
    duplicate_keys: dict[tuple[Any, ...], int] = {}

    for line, (_, series) in enumerate(frame.iterrows(), 1):
        row = series.to_dict()
        if _row_empty(row):
            statuses.append("vide")
            continue
        line_problems: list[dict[str, Any]] = []
        client = _text(row.get("Client"))
        client_key = normalize_client(client)
        reference_rate = vat_rate_for(client, referentiel)

        if not client:
            line_problems.append(_problem(line, "V1_CLIENT_MISSING", "bloquant", "client obligatoire"))
        elif reference_rate is None:
            line_problems.append(_problem(line, "V2_CLIENT_UNKNOWN", "avertissement",
                                          "client absent du référentiel TVA — taux par défaut de 20 % appliqué, modifiable manuellement"))

        amount = None
        try:
            amount = to_decimal(row.get("Montant HT"))
        except ValueError:
            line_problems.append(_problem(line, "V3_AMOUNT_INVALID", "bloquant", "montant HT invalide"))
        if amount is None and not any(p["code"] == "V3_AMOUNT_INVALID" for p in line_problems):
            line_problems.append(_problem(line, "V3_AMOUNT_INVALID", "bloquant", "montant HT invalide"))
        elif amount is not None:
            if amount < 0 and not settings.allow_negative_amounts:
                line_problems.append(_problem(line, "V4_AMOUNT_NEGATIVE", "bloquant", "montant HT négatif interdit"))
            elif amount == 0:
                line_problems.append(_problem(line, "V4_AMOUNT_ZERO", "avertissement", "montant HT égal à zéro"))

        # L'axe analytique est facultatif : une écriture générale reste
        # valide lorsqu'aucun axe n'est fourni par la source.
        account = _account(row.get("N° compte"))
        if account not in set(settings.allowed_revenue_accounts):
            line_problems.append(_problem(line, "V6_ACCOUNT_INVALID", "bloquant", "numéro de compte non autorisé"))

        try:
            entered_rate = _rate(row.get("TVA %"))
        except ValueError:
            entered_rate = None
            line_problems.append(_problem(line, "V7_VAT_INVALID", "bloquant", "taux de TVA invalide"))
        if entered_rate is not None and reference_rate is not None and entered_rate != reference_rate:
            line_problems.append(_problem(line, "V7_VAT_MISMATCH", "bloquant", "taux de TVA différent du référentiel client"))

        try:
            invoice_status = eligibility(row, cutoff)
        except ValueError as exc:
            invoice_status = "invalide"
            line_problems.append(_problem(line, "V8_DATE_INVALID", "bloquant", str(exc)))
        else:
            if invoice_status == "exclue":
                line_problems.append(_problem(line, "V8_INVOICE_AFTER_CUTOFF", "avertissement", "date de facturation anticipée antérieure ou égale à la clôture — ligne exclue de la FAE"))
            elif invoice_status == "eligible_sans_date":
                line_problems.append(_problem(line, "V8_INVOICE_DATE_MISSING", "avertissement", "date de facturation anticipée non renseignée — ligne incluse avec avertissement"))

        try:
            start = _date(row.get("Date début"))
            end = _date(row.get("Date fin"))
        except ValueError as exc:
            start = end = None
            line_problems.append(_problem(line, "V9_V10_PERIOD_INVALID", "bloquant", str(exc)))
        if start is not None and start > cutoff:
            line_problems.append(_problem(line, "V9_START_AFTER_CUTOFF", "bloquant", "date début postérieure à la clôture"))
        if start is not None and end is not None and start > end:
            line_problems.append(_problem(line, "V10_PERIOD_REVERSED", "bloquant", "date début postérieure à la date fin"))
        if start is None or end is None:
            line_problems.append(_problem(line, "V11_PERIOD_MISSING", "avertissement", "dates début/fin non renseignées"))

        duplicate_key = (client_key, _text(row.get("Libellé facture")), amount, _text(row.get("Code analytique")), account,
                         start, end)
        if duplicate_key in duplicate_keys:
            line_problems.append(_problem(line, "V12_DUPLICATE", "bloquant", "doublon exact de ligne FAE"))
        else:
            duplicate_keys[duplicate_key] = line

        has_blocking = any(p["severity"] == "bloquant" for p in line_problems)
        if has_blocking:
            status = "invalide"
        elif invoice_status == "exclue":
            status = "exclue"
        elif line_problems:
            status = "valide_avertissement"
        else:
            status = "valide"
        problems.extend(line_problems)
        statuses.append(status)

    status_series = pd.Series(statuses, index=frame.index, dtype="string")
    return ValidationResult(problems=problems, statuses=status_series,
                            has_blocking=any(p["severity"] == "bloquant" for p in problems))

