"""Validation métier des lignes CCA, indépendante de Streamlit."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
import re
from collections.abc import Mapping
from typing import Any

import pandas as pd

from .cca import compute_row, period_days
from .money import to_decimal
from .parsing import clean_text, parse_date, parse_invoice_date
from .schema import (
    CCA_EXPENSE_ACCOUNT_PATTERN,
    CCA_FORCE_ENABLED,
    CCA_LONG_PERIOD_DAYS,
    CCA_MIN_INVOICE_DATE,
    CCA_REJECT_NEGATIVE_HT,
)
from .validation import ValidationResult


@dataclass(frozen=True)
class CcaValidationConfig:
    """Paramètres métier modifiables sans changer les règles CCA."""

    expense_account_pattern: str = CCA_EXPENSE_ACCOUNT_PATTERN
    long_period_days: int = CCA_LONG_PERIOD_DAYS
    min_invoice_date: date = CCA_MIN_INVOICE_DATE
    force_enabled: bool = CCA_FORCE_ENABLED
    reject_negative_ht: bool = CCA_REJECT_NEGATIVE_HT
    control_tolerance: Decimal = Decimal("0.01")


def _config(value: CcaValidationConfig | Mapping[str, Any] | None) -> CcaValidationConfig:
    if value is None:
        return CcaValidationConfig()
    if isinstance(value, CcaValidationConfig):
        return value
    min_date = value.get("min_invoice_date", CCA_MIN_INVOICE_DATE)
    if not isinstance(min_date, date):
        min_date = parse_date(min_date) or CCA_MIN_INVOICE_DATE
    return CcaValidationConfig(
        expense_account_pattern=str(value.get("expense_account_pattern", value.get("account_pattern", CCA_EXPENSE_ACCOUNT_PATTERN))),
        long_period_days=int(value.get("long_period_days", CCA_LONG_PERIOD_DAYS)),
        min_invoice_date=min_date,
        force_enabled=bool(value.get("force_enabled", CCA_FORCE_ENABLED)),
        reject_negative_ht=bool(value.get("reject_negative_ht", CCA_REJECT_NEGATIVE_HT)),
        control_tolerance=Decimal(str(value.get("control_tolerance", "0.01"))),
    )


def _blank(value: Any) -> bool:
    if value is None or value is pd.NA or value is pd.NaT:
        return True
    try:
        missing = pd.isna(value)
        if not hasattr(missing, "__len__") and bool(missing):
            return True
    except (TypeError, ValueError):
        pass
    return isinstance(value, str) and not value.strip()


def _text(value: Any) -> str:
    return "" if _blank(value) else clean_text(value)


def _value(row: Mapping[str, Any], *names: str) -> Any:
    for name in names:
        if name in row:
            return row[name]
    targets = {name.casefold() for name in names}
    for key, value in row.items():
        if str(key).strip().casefold() in targets:
            return value
    return None


def _account(value: Any) -> str:
    if _blank(value):
        return ""
    try:
        number = to_decimal(value)
        if number is not None and number == number.to_integral_value():
            return str(int(number))
    except ValueError:
        pass
    return _text(value)


def _date_or_none(value: Any) -> date | None:
    if _blank(value):
        return None
    try:
        return parse_date(value)
    except (TypeError, ValueError, OverflowError):
        return None


def _problem(line: int, code: str, severity: str, message: str) -> dict[str, Any]:
    return {"line": line, "code": code, "severity": severity, "message": message}


def _row_empty(row: Mapping[str, Any]) -> bool:
    return all(_blank(value) for value in row.values())


def _control_value(row: Mapping[str, Any], *names: str) -> Any:
    return _value(row, *names)


def validate_cca(
    frame: pd.DataFrame,
    date_cloture: date | str,
    config: CcaValidationConfig | Mapping[str, Any] | None = None,
) -> ValidationResult:
    """Applique les règles K1 à K14 et retourne problèmes et statuts.

    Les numéros de ligne sont relatifs à la grille (première ligne = 1).
    Les informations métier ne dégradent pas une ligne en avertissement ;
    seuls les avertissements et blocages modifient le statut.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour la validation CCA.")
    try:
        cutoff = parse_date(date_cloture)
    except (TypeError, ValueError, OverflowError) as exc:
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
        supplier = _text(_value(row, "Fournisseur", "Fournisseurs"))
        analytic = _text(_value(row, "Analytique", "Code analytique"))
        account = _account(_value(row, "N° compte", "N° compte", "Compte", "Numéro de compte"))

        if not supplier:
            line_problems.append(_problem(line, "K1_SUPPLIER_MISSING", "bloquant", "fournisseur obligatoire"))

        amount: Decimal | None = None
        try:
            amount = to_decimal(_value(row, "Montant HT", "HT", "Total HT"))
        except ValueError:
            line_problems.append(_problem(line, "K2_AMOUNT_INVALID", "bloquant", "montant HT invalide"))
        if amount is None and not any(item["code"] == "K2_AMOUNT_INVALID" for item in line_problems):
            line_problems.append(_problem(line, "K2_AMOUNT_INVALID", "bloquant", "montant HT obligatoire et numérique"))
        elif amount is not None:
            if amount < 0 and settings.reject_negative_ht:
                line_problems.append(_problem(line, "K2_AMOUNT_NEGATIVE", "bloquant", "montant HT négatif interdit"))
            elif amount == 0:
                line_problems.append(_problem(line, "K2_AMOUNT_ZERO", "avertissement", "montant HT égal à zéro : aucune écriture générée"))

        # Le code analytique est facultatif pour une CCA.
        if not re.fullmatch(settings.expense_account_pattern, account):
            if account == "486":
                message = "le compte 486 est ajouté automatiquement ; saisissez un compte de charge de classe 6"
            else:
                message = "numéro de compte de charge invalide : un compte de classe 6 est attendu"
            line_problems.append(_problem(line, "K4_ACCOUNT_INVALID", "bloquant", message))

        start_raw = _value(row, "Date début", "Début")
        end_raw = _value(row, "Date fin", "Fin")
        start = _date_or_none(start_raw)
        end = _date_or_none(end_raw)
        if _blank(start_raw) or _blank(end_raw) or start is None or end is None:
            line_problems.append(_problem(line, "K5_PERIOD_INVALID", "bloquant", "dates début et fin obligatoires et valides"))
        elif start > end:
            line_problems.append(_problem(line, "K6_PERIOD_REVERSED", "bloquant", "date début postérieure à la date fin"))

        computed = compute_row(row, cutoff, settings)
        retained_cca = computed["cca"]
        if start is not None and end is not None and start <= end:
            if end <= cutoff and retained_cca == Decimal("0.00"):
                line_problems.append(_problem(line, "K7_NO_CCA", "info", "période terminée à la clôture : sans CCA"))
            if start > cutoff:
                line_problems.append(_problem(line, "K8_CCA_FULL", "info", "début après la clôture : CCA égal à 100 % du HT"))
            try:
                days = period_days(start, end)
            except ValueError:
                days = None
            if days is not None and days > settings.long_period_days:
                line_problems.append(_problem(line, "K9_LONG_PERIOD", "avertissement", f"période de {days} jours supérieure au seuil de {settings.long_period_days} jours"))

        invoice_raw = _value(row, "Date facture")
        # ``pd.NA``/``NaT`` doivent rester une date facture absente, pas un
        # texte invalide produit par leur représentation Python.
        invoice = parse_invoice_date(None if _blank(invoice_raw) else invoice_raw)
        if invoice.kind == "invalide":
            line_problems.append(_problem(line, "K10_INVOICE_INVALID", "bloquant", "date facture invalide (date ou FNP attendue)"))
        elif invoice.kind == "vide":
            line_problems.append(_problem(line, "K10_INVOICE_MISSING", "avertissement", "date facture non renseignée"))
        elif invoice.kind == "fnp":
            line_problems.append(_problem(line, "K10_INVOICE_FNP", "info", "date facture FNP"))
        elif invoice.date is not None:
            if invoice.date < settings.min_invoice_date:
                line_problems.append(_problem(line, "K10_INVOICE_TOO_OLD", "avertissement", f"date facture aberrante ({invoice.date:%d/%m/%Y})"))
            elif invoice.date > cutoff:
                line_problems.append(_problem(line, "K10_INVOICE_AFTER_CUTOFF", "avertissement", "date facture postérieure à la clôture"))

        forced_raw = _value(row, "CCA forcé", "CCA force", "CCA forcé (manuel)")
        forced = None
        if settings.force_enabled and not _blank(forced_raw):
            try:
                forced = to_decimal(forced_raw)
            except ValueError:
                line_problems.append(_problem(line, "K11_FORCE_INVALID", "bloquant", "CCA forcé invalide"))
            if forced is not None and amount is not None:
                if forced < 0 or forced > amount:
                    line_problems.append(_problem(line, "K11_FORCE_RANGE", "bloquant", f"CCA forcé ({forced:.2f}) hors de l'intervalle 0 à HT ({amount:.2f})"))
                elif _blank(_value(row, "Note", "Notes", "Justification")):
                    line_problems.append(_problem(line, "K11_FORCE_NOTE_MISSING", "bloquant", "une note justifiant le CCA forcé est obligatoire"))
                else:
                    calculated_text = (f"{computed['cca_calcule']:.2f}"
                                       if computed["cca_calcule"] is not None else "indisponible")
                    line_problems.append(_problem(line, "K11_FORCE_APPLIED", "avertissement", f"CCA forcé (calculé : {calculated_text})"))

        invoice_key = invoice.date.isoformat() if invoice.kind == "date" and invoice.date else invoice.kind
        duplicate_key = (supplier.casefold(), invoice_key, start, end, amount, account, analytic.casefold())
        if duplicate_key in duplicate_keys:
            line_problems.append(_problem(line, "K12_DUPLICATE", "bloquant", f"doublon exact de la ligne {duplicate_keys[duplicate_key]}"))
        else:
            duplicate_keys[duplicate_key] = line

        if computed["cca_calcule"] is not None:
            raw_control = _control_value(row, "CCA fichier", "CCA import", "CCA source")
            if not _blank(raw_control):
                try:
                    control = to_decimal(raw_control)
                except ValueError:
                    control = None
                if control is None or abs(control - computed["cca_calcule"]) > settings.control_tolerance:
                    line_problems.append(_problem(line, "K14_CONTROL_MISMATCH", "avertissement", "écart entre le CCA du fichier et le CCA recalculé"))
            raw_ratio = _control_value(row, "Prorata fichier", "Prorata import", "Prorata source")
            if not _blank(raw_ratio):
                try:
                    ratio = to_decimal(raw_ratio)
                except ValueError:
                    ratio = None
                if ratio is None or abs(ratio - computed["prorata"]) > Decimal("0.0001"):
                    line_problems.append(_problem(line, "K14_CONTROL_MISMATCH", "avertissement", "écart entre le prorata du fichier et le prorata recalculé"))

        blocking = any(item["severity"] == "bloquant" for item in line_problems)
        warning = any(item["severity"] == "avertissement" for item in line_problems)
        if blocking:
            status = "invalide"
        elif retained_cca is not None and retained_cca == Decimal("0.00"):
            status = "sans_cca"
        elif warning:
            status = "valide_avertissement"
        else:
            status = "valide"
        problems.extend(line_problems)
        statuses.append(status)

    return ValidationResult(
        problems=problems,
        statuses=pd.Series(statuses, index=frame.index, dtype="string"),
        has_blocking=any(item["severity"] == "bloquant" for item in problems),
    )
