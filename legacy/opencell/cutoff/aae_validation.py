"""Validation métier des avoirs à établir (AAE), sans dépendance à Streamlit.

Les règles suivent les règles A1 à A16 du guide AAE.  Le module ne modifie
jamais la grille : il produit uniquement un rapport de problèmes et un statut
par ligne, réutilisable par l'interface et le futur journal comptable.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from collections.abc import Mapping
from typing import Any

import pandas as pd

from .money import to_decimal, round_money
from .parsing import clean_text, parse_amount, parse_date, parse_rate
from .referentiel import normalize_client, vat_rate_for
from .schema import ALLOWED_AAE_REVENUE_ACCOUNTS
from .validation import ValidationResult


@dataclass(frozen=True)
class AaeValidationConfig:
    """Paramètres configurables sans changer les règles par défaut."""

    allowed_revenue_accounts: tuple[str, ...] = ALLOWED_AAE_REVENUE_ACCOUNTS
    control_tolerance: Decimal = Decimal("0.01")


def _config(value: AaeValidationConfig | Mapping[str, Any] | None) -> AaeValidationConfig:
    if value is None:
        return AaeValidationConfig()
    if isinstance(value, AaeValidationConfig):
        return value
    accounts = value.get("allowed_revenue_accounts", value.get("allowed_accounts", ALLOWED_AAE_REVENUE_ACCOUNTS))
    return AaeValidationConfig(
        tuple(_account(item) for item in accounts),
        Decimal(str(value.get("control_tolerance", "0.01"))),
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
    """Retourne une valeur en tolérant les variantes de casse et d'intitulé."""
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


def _problem(line: int, code: str, severity: str, message: str) -> dict[str, Any]:
    return {"line": line, "code": code, "severity": severity, "message": message}


def _row_empty(row: Mapping[str, Any]) -> bool:
    return all(_blank(value) for value in row.values())


def _date(value: Any) -> date | None:
    if _blank(value):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return parse_date(value)


def _control(row: Mapping[str, Any], *names: str) -> Any:
    return _value(row, *names)


def validate_aae(
    frame: pd.DataFrame,
    date_cloture: date | datetime | str,
    referentiel: Mapping[str, Decimal],
    config: AaeValidationConfig | Mapping[str, Any] | None = None,
) -> ValidationResult:
    """Valide une grille AAE et retourne problèmes, statuts et blocage global."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour la validation AAE.")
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
    valid_rows: list[tuple[int, Decimal, Decimal]] = []

    for line, (_, series) in enumerate(frame.iterrows(), 1):
        row = series.to_dict()
        if _row_empty(row):
            statuses.append("vide")
            continue
        line_problems: list[dict[str, Any]] = []
        client = _text(_value(row, "Client"))
        label = _text(_value(row, "Libellé facture", "Libelle facture", "Libellé", "Désignation"))
        analytic = _text(_value(row, "Code analytique", "Analytique"))
        account = _account(_value(row, "N° compte", "N° compte", "Compte", "Compte général", "Numéro de compte"))
        reference_rate = vat_rate_for(client, referentiel)

        if not client:
            line_problems.append(_problem(line, "A1_CLIENT_MISSING", "bloquant", "client obligatoire"))
        if not label:
            line_problems.append(_problem(line, "A2_LABEL_MISSING", "avertissement", "libellé facture non renseigné"))

        amount: Decimal | None = None
        try:
            amount = parse_amount(_value(row, "Montant HT", "HT", "Total HT"))
        except ValueError:
            line_problems.append(_problem(line, "A3_AMOUNT_INVALID", "bloquant", "montant HT invalide"))
        if amount is None and not any(p["code"] == "A3_AMOUNT_INVALID" for p in line_problems):
            line_problems.append(_problem(line, "A3_AMOUNT_INVALID", "bloquant", "montant HT obligatoire et numérique"))
        elif amount is not None:
            if amount < 0:
                line_problems.append(_problem(line, "A3_AMOUNT_NEGATIVE", "bloquant", "montant HT négatif interdit : saisir le montant en positif, le sens est porté par l’écriture"))
            elif amount == 0:
                line_problems.append(_problem(line, "A3_AMOUNT_ZERO", "avertissement", "montant HT égal à zéro : aucune écriture générée"))

        # Le code analytique est facultatif pour une AAE.
        if account not in set(settings.allowed_revenue_accounts):
            line_problems.append(_problem(line, "A5_ACCOUNT_INVALID", "bloquant", "numéro de compte non autorisé"))

        entered_rate: Decimal | None = None
        raw_rate = _value(row, "TVA %", "Taux TVA", "Taux de TVA")
        try:
            entered_rate = parse_rate(raw_rate)
        except ValueError:
            line_problems.append(_problem(line, "A6_VAT_INVALID", "bloquant", "taux de TVA invalide"))
        if entered_rate is None and reference_rate is None:
            line_problems.append(_problem(line, "A6_VAT_MISSING", "bloquant", "taux de TVA introuvable : renseignez le taux pour ce client"))
        elif entered_rate is not None and reference_rate is not None and entered_rate != reference_rate:
            line_problems.append(_problem(line, "A7_VAT_MISMATCH", "bloquant", "taux de TVA différent du référentiel client"))
        elif entered_rate is not None and reference_rate is None:
            line_problems.append(_problem(line, "A8_CLIENT_UNKNOWN", "avertissement", "client absent du référentiel TVA : taux saisi utilisé"))
        effective_rate = entered_rate if entered_rate is not None else reference_rate
        if effective_rate is not None and effective_rate > Decimal("0.30"):
            line_problems.append(_problem(line, "A9_VAT_SUSPECT", "avertissement", "taux de TVA supérieur à 30 % : vérifiez la saisie"))

        start = end = None
        try:
            start = _date(_value(row, "Date début", "Début"))
            end = _date(_value(row, "Date fin", "Fin"))
        except ValueError as exc:
            line_problems.append(_problem(line, "A10_DATE_INVALID", "bloquant", str(exc)))
        if start is not None and end is not None and start > end:
            line_problems.append(_problem(line, "A10_PERIOD_REVERSED", "bloquant", "date début postérieure à la date fin"))
        if start is None or end is None:
            line_problems.append(_problem(line, "A11_PERIOD_MISSING", "avertissement", "période non renseignée"))
        if start is not None and start > cutoff:
            line_problems.append(_problem(line, "A12_START_AFTER_CUTOFF", "avertissement", "date début postérieure à la clôture"))
        if not _text(_value(row, "Raisons", "Raison", "Motif")):
            line_problems.append(_problem(line, "A13_REASON_MISSING", "avertissement", "raison non renseignée"))

        key = (normalize_client(client), label.casefold(), amount, analytic.casefold(), account, start, end)
        if key in duplicate_keys:
            line_problems.append(_problem(line, "A14_DUPLICATE", "bloquant", f"doublon exact de la ligne {duplicate_keys[key]}"))
        else:
            duplicate_keys[key] = line

        # Les colonnes TVA/TTC du fichier importé servent uniquement au contrôle.
        if amount is not None and effective_rate is not None:
            expected_vat = round_money(amount * effective_rate)
            expected_ttc = amount + expected_vat
            for names, expected, label_control in (
                (("TVA fichier", "TVA importée", "TVA source"), expected_vat, "TVA"),
                (("TTC fichier", "TTC importé", "TTC source"), expected_ttc, "TTC"),
            ):
                raw_control = _control(row, *names)
                if not _blank(raw_control):
                    try:
                        actual = parse_amount(raw_control)
                    except ValueError:
                        actual = None
                    if actual is None or abs(actual - expected) > settings.control_tolerance:
                        line_problems.append(_problem(line, "A16_CONTROL_MISMATCH", "avertissement", f"écart entre le {label_control} du fichier et le {label_control} recalculé"))

            if amount != Decimal("0"):
                valid_rows.append((line, amount, expected_vat))

        blocking = any(p["severity"] == "bloquant" for p in line_problems)
        statuses.append("invalide" if blocking else ("valide_avertissement" if line_problems else "valide"))
        problems.extend(line_problems)

    # A15 : contrôle comptable global sur les lignes calculables.
    if valid_rows:
        debit = sum((ht + vat for _, ht, vat in valid_rows), Decimal("0"))
        credit = sum((ht + vat for _, ht, vat in valid_rows), Decimal("0"))
        if round_money(debit) != round_money(credit):
            problems.append(_problem(0, "A15_UNBALANCED", "bloquant", "écriture AAE déséquilibrée : total débit différent du total crédit"))

    return ValidationResult(
        problems=problems,
        statuses=pd.Series(statuses, index=frame.index, dtype="string"),
        has_blocking=any(p["severity"] == "bloquant" for p in problems),
    )
