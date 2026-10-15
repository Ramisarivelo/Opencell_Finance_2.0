"""Validation métier FNP, indépendante de Streamlit et du journal."""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
import re
from collections.abc import Mapping
from typing import Any

import pandas as pd

from .expression import ExpressionError
from .fnp import compute_row, vat_rate_fraction
from .money import to_decimal
from .parsing import clean_text, parse_date
from .schema import (FNP_ACCOUNT_PATTERN, FNP_COMMON_VAT_RATES,
                     FNP_FORBIDDEN_ACCOUNTS, FNP_TOTAL_TOLERANCE)
from .validation import ValidationResult


@dataclass(frozen=True)
class FnpValidationConfig:
    """Paramètres des règles FNP, modifiables sans modifier le moteur."""

    expense_account_pattern: str = FNP_ACCOUNT_PATTERN
    forbidden_accounts: frozenset[str] = FNP_FORBIDDEN_ACCOUNTS
    usual_vat_rates: tuple[float, ...] = FNP_COMMON_VAT_RATES
    force_enabled: bool = True
    calculate_ht: bool = True
    reject_negative_ht: bool = True
    control_tolerance: Decimal = Decimal("0.01")
    total_tolerance: Decimal = FNP_TOTAL_TOLERANCE


def _config(value: FnpValidationConfig | Mapping[str, Any] | None) -> FnpValidationConfig:
    if value is None:
        return FnpValidationConfig()
    if isinstance(value, FnpValidationConfig):
        return value
    usual = value.get("usual_vat_rates", value.get("common_vat_rates", FNP_COMMON_VAT_RATES))
    return FnpValidationConfig(
        expense_account_pattern=str(value.get("expense_account_pattern", FNP_ACCOUNT_PATTERN)),
        forbidden_accounts=frozenset(str(x) for x in value.get("forbidden_accounts", FNP_FORBIDDEN_ACCOUNTS)),
        usual_vat_rates=tuple(float(x) for x in usual),
        force_enabled=bool(value.get("force_enabled", value.get("force_vat", True))),
        calculate_ht=bool(value.get("calculate_ht", True)),
        reject_negative_ht=bool(value.get("reject_negative_ht", True)),
        control_tolerance=Decimal(str(value.get("control_tolerance", "0.01"))),
        total_tolerance=Decimal(str(value.get("total_tolerance", "0.05"))),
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
    wanted = {name.casefold() for name in names}
    for key, value in row.items():
        if str(key).strip().casefold() in wanted:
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


def _amount(row: Mapping[str, Any]) -> tuple[Decimal | None, str | None]:
    raw = _value(row, "Montant HT", "HT")
    try:
        return to_decimal(raw), None
    except ValueError as exc:
        return None, str(exc)


def _control(row: Mapping[str, Any], *names: str) -> Any:
    return _value(row, *names)


def validate_fnp(
    frame: pd.DataFrame,
    date_cloture: Any,
    config: FnpValidationConfig | Mapping[str, Any] | None = None,
) -> ValidationResult:
    """Applique N1 à N12 et retourne problèmes, statuts et blocage global."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour la validation FNP.")
    cutoff = parse_date(date_cloture)
    if cutoff is None:
        raise ValueError("La date de clôture est obligatoire.")
    settings = _config(config)
    problems: list[dict[str, Any]] = []
    statuses: list[str] = []
    exact_seen: dict[tuple[Any, ...], int] = {}
    description_amounts: dict[str, set[Decimal]] = {}

    for line, (_, series) in enumerate(frame.iterrows(), 1):
        row = series.to_dict()
        if _row_empty(row):
            statuses.append("vide")
            continue
        line_problems: list[dict[str, Any]] = []
        description = _text(_value(row, "Description", "Libellé", "Libelle"))
        analytic = _text(_value(row, "Analytique", "Code analytique"))
        account = _account(_value(row, "N° compte", "Compte", "Numéro de compte"))
        amount, amount_error = _amount(row)
        has_expression = not _blank(_value(row, "Calcul HT")) and settings.calculate_ht
        computed = compute_row(row, cutoff, settings)
        # L'expression est la source du HT lorsqu'elle est active ; sinon le
        # montant saisi reste disponible même si le taux TVA manque.
        ht = computed["ht"] if has_expression else amount

        if not description:
            line_problems.append(_problem(line, "N1_DESCRIPTION_MISSING", "bloquant", "description obligatoire"))
        if amount_error and not has_expression:
            line_problems.append(_problem(line, "N2_AMOUNT_INVALID", "bloquant", "montant HT invalide"))
        elif ht is None and not has_expression:
            line_problems.append(_problem(line, "N2_AMOUNT_MISSING", "bloquant", "montant HT obligatoire et numérique"))
        elif ht is not None and ht < 0 and settings.reject_negative_ht:
            line_problems.append(_problem(line, "N2_AMOUNT_NEGATIVE", "bloquant", "montant HT négatif interdit"))
        elif ht == Decimal("0.00"):
            line_problems.append(_problem(line, "N2_AMOUNT_ZERO", "info", "Sans FNP"))

        account_valid = (bool(re.fullmatch(settings.expense_account_pattern, account))
                         and account not in settings.forbidden_accounts
                         and account != "601")
        if not account_valid:
            severity = "bloquant" if ht not in (None, Decimal("0.00")) else "avertissement"
            if account in settings.forbidden_accounts:
                message = f"le compte {account} est ajouté automatiquement"
            else:
                message = "numéro de compte de charge invalide : un compte de classe 6 est attendu"
            line_problems.append(_problem(line, "N3_ACCOUNT_INVALID", severity, message))

        # L'analytique n'est pas obligatoire. Lorsqu'il est renseigné, on
        # conserve toutefois le contrôle de son format.
        analytic_valid = not analytic or bool(re.fullmatch(r"[A-Za-z0-9-]{3,10}", analytic))
        if not analytic_valid:
            line_problems.append(_problem(line, "N4_ANALYTIC_INVALID", "bloquant", "code analytique invalide (3 à 10 caractères alphanumériques ou tirets)"))

        raw_rate = _value(row, "Taux TVA (%)", "Taux TVA", "TVA %")
        rate = None
        try:
            rate = vat_rate_fraction(row)
        except (ValueError, TypeError):
            line_problems.append(_problem(line, "N5_VAT_INVALID", "bloquant", "taux TVA invalide : une valeur de 0 à 100 % est attendue"))
        if rate is None and _blank(raw_rate):
            severity = "bloquant" if ht not in (None, Decimal("0.00")) else "avertissement"
            line_problems.append(_problem(line, "N5_VAT_MISSING", severity, "taux TVA obligatoire pour une ligne non nulle"))
        elif rate is not None:
            percentage = rate * 100
            if float(percentage) not in settings.usual_vat_rates:
                line_problems.append(_problem(line, "N5_VAT_UNUSUAL", "avertissement", f"taux TVA inhabituel : {percentage:g} %"))
            if percentage == 0 and ht not in (None, Decimal("0.00")):
                line_problems.append(_problem(line, "N6_VAT_ZERO", "info", "exonération ou autoliquidation à confirmer"))

        expression = _value(row, "Calcul HT")
        if not _blank(expression) and computed["erreur_calcul"]:
            line_problems.append(_problem(line, "N8_CALCULATION_INVALID", "bloquant", computed["erreur_calcul"]))
        elif ht is not None and ht < 0 and not settings.reject_negative_ht:
            line_problems.append(_problem(line, "N8_CALCULATION_NEGATIVE", "bloquant", "résultat de Calcul HT négatif interdit"))

        forced_raw = _value(row, "TVA forcée", "TVA forcee")
        forced = None
        if settings.force_enabled and not _blank(forced_raw):
            try:
                forced = to_decimal(forced_raw)
            except ValueError:
                line_problems.append(_problem(line, "N7_FORCED_VAT_INVALID", "bloquant", "TVA forcée invalide"))
            if forced is not None and ht is not None:
                if forced < 0 or forced > ht:
                    line_problems.append(_problem(line, "N7_FORCED_VAT_RANGE", "bloquant", f"TVA forcée ({forced:.2f}) hors de l'intervalle 0 à HT ({ht:.2f})"))
                elif _blank(_value(row, "Note", "Notes")):
                    line_problems.append(_problem(line, "N7_FORCED_VAT_NOTE_MISSING", "bloquant", "une note justifiant la TVA forcée est obligatoire"))
                else:
                    line_problems.append(_problem(line, "N7_FORCED_VAT_APPLIED", "avertissement", f"TVA forcée ({forced:.2f}) ; TVA calculée : {(computed['tva_calculee'] or Decimal('0')):.2f}"))

        if ht is not None and ht != Decimal("0.00"):
            normalized = description.casefold()
            description_amounts.setdefault(normalized, set()).add(ht)
            key = (normalized, account, analytic.casefold(), ht, rate)
            if key in exact_seen:
                line_problems.append(_problem(line, "N9_DUPLICATE", "bloquant", f"doublon exact de la ligne {exact_seen[key]}"))
            else:
                exact_seen[key] = line

        # N10 est évalué après la boucle pour voir toutes les occurrences.
        for field, expected in (("Montant HT", computed["ht"]), ("TVA", computed["tva"]), ("TTC", computed["ttc"])):
            raw_control = _control(row, f"{field} fichier", f"{field} import", f"{field} source")
            if not _blank(raw_control) and expected is not None:
                try:
                    actual = to_decimal(raw_control)
                except ValueError:
                    actual = None
                if actual is None or abs(actual - expected) > settings.control_tolerance:
                    line_problems.append(_problem(line, "N12_CONTROL_MISMATCH", "avertissement", f"écart entre {field} du fichier et {field} recalculé"))

        blocking = any(p["severity"] == "bloquant" for p in line_problems)
        warning = any(p["severity"] == "avertissement" for p in line_problems)
        if blocking:
            status = "invalide"
        elif ht == Decimal("0.00") or computed["ttc"] == Decimal("0.00"):
            status = "sans_fnp"
        elif warning:
            status = "valide_avertissement"
        else:
            status = "valide"
        statuses.append(status)
        problems.extend(line_problems)

    for description, amounts in description_amounts.items():
        if len(amounts) > 1:
            # Ajout sur les lignes concernées, sans transformer l'information
            # en blocage ni modifier leur statut valide.
            for line, (_, series) in enumerate(frame.iterrows(), 1):
                if _text(_value(series.to_dict(), "Description", "Libellé", "Libelle")).casefold() == description:
                    problems.append(_problem(line, "N10_DESCRIPTION_AMOUNTS", "avertissement", "même description avec des montants HT différents"))

    # Les avertissements N10 sont déterminés après le parcours pour comparer
    # toutes les lignes ; ils doivent néanmoins apparaître dans le statut.
    for problem in problems:
        if problem["code"] == "N10_DESCRIPTION_AMOUNTS":
            position = problem["line"] - 1
            if statuses[position] == "valide":
                statuses[position] = "valide_avertissement"

    return ValidationResult(problems=problems,
                            statuses=pd.Series(statuses, index=frame.index, dtype="string"),
                            has_blocking=any(p["severity"] == "bloquant" for p in problems))
