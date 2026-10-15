"""Validation métier des lignes PCA, indépendante de l'interface utilisateur."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
import re
from collections.abc import Mapping
from typing import Any

import pandas as pd

from .money import to_decimal
from .pca import compute_row
from .parsing import clean_text, parse_amount, parse_date
from .schema import ALLOWED_PCA_REVENUE_ACCOUNTS
from .validation import ValidationResult


@dataclass(frozen=True)
class PcaValidationConfig:
    """Paramètres configurables sans modifier les règles PCA."""

    allowed_revenue_accounts: tuple[str, ...] = ALLOWED_PCA_REVENUE_ACCOUNTS
    check_invoice_month: bool = False
    control_tolerance: Decimal = Decimal("0.01")


def _config(value: PcaValidationConfig | Mapping[str, Any] | None) -> PcaValidationConfig:
    if value is None:
        return PcaValidationConfig()
    if isinstance(value, PcaValidationConfig):
        return value
    accounts = value.get("allowed_revenue_accounts", value.get("allowed_accounts", ALLOWED_PCA_REVENUE_ACCOUNTS))
    return PcaValidationConfig(
        tuple(_account(item) for item in accounts),
        bool(value.get("check_invoice_month", value.get("check_invoice_date", False))),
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


def _value(row: Mapping[str, Any], column: str) -> Any:
    """Lit une colonne sans dépendre de la casse de son en-tête Excel."""
    if column in row:
        return row[column]
    target = column.casefold()
    for key, value in row.items():
        if str(key).casefold() == target:
            return value
    return None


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


def _problem(line: int, code: str, severity: str, message: str) -> dict[str, Any]:
    return {"line": line, "code": code, "severity": severity, "message": message}


def _row_empty(row: Mapping[str, Any]) -> bool:
    return all(_blank(value) for value in row.values())


def _invoice_multiple(invoice: str) -> bool:
    if not invoice or invoice.casefold() == "fae":
        return False
    return "+" in invoice or len(re.findall(r"F-\d{6}-\d+", invoice, flags=re.IGNORECASE)) > 1


def _invoice_after_cutoff(invoice: str, cutoff: date) -> bool:
    match = re.search(r"F-(\d{4})(\d{2})-", invoice, flags=re.IGNORECASE)
    if not match:
        return False
    year, month = int(match.group(1)), int(match.group(2))
    return (year, month) > (cutoff.year, cutoff.month)


def _date_or_none(value: Any) -> date | None:
    try:
        return parse_date(value)
    except ValueError:
        return None


def validate_pca(
    frame: pd.DataFrame,
    date_cloture: date | str,
    config: PcaValidationConfig | Mapping[str, Any] | None = None,
) -> ValidationResult:
    """Applique les règles P1 à P13 et P15 à une grille PCA.

    Les numéros de ligne sont relatifs à la grille (première ligne = 1).
    ``ValidationResult`` expose les problèmes, les statuts et ``has_blocking``
    de la même façon que la validation FAE.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour la validation PCA.")
    try:
        cutoff = parse_date(date_cloture)
    except ValueError as exc:
        raise ValueError(f"Date de clôture invalide : {exc}") from exc
    if cutoff is None:
        raise ValueError("La date de clôture est obligatoire.")
    settings = _config(config)
    problems: list[dict[str, Any]] = []
    statuses: list[str] = []
    duplicate_keys: dict[tuple[Any, ...], int] = {}
    invoice_clients: dict[str, list[tuple[int, str]]] = {}

    # Première passe : indexer les numéros partagés afin de rendre la règle P11
    # indépendante de l'ordre d'affichage.
    for line, (_, series) in enumerate(frame.iterrows(), 1):
        row = series.to_dict()
        invoice = _text(_value(row, "N° facture"))
        client = _text(_value(row, "Client"))
        if invoice and invoice.casefold() != "fae":
            invoice_clients.setdefault(invoice.casefold(), []).append((line, client))

    for line, (_, series) in enumerate(frame.iterrows(), 1):
        row = series.to_dict()
        if _row_empty(row):
            statuses.append("vide")
            continue
        line_problems: list[dict[str, Any]] = []
        client = _text(_value(row, "Client"))
        invoice = _text(_value(row, "N° facture"))
        if not client:
            line_problems.append(_problem(line, "P1_CLIENT_MISSING", "bloquant", "client obligatoire"))

        amount: Decimal | None = None
        try:
            amount = parse_amount(_value(row, "Montant HT"))
        except ValueError:
            line_problems.append(_problem(line, "P2_AMOUNT_INVALID", "bloquant", "montant HT invalide"))
        if amount is None and not any(item["code"] == "P2_AMOUNT_INVALID" for item in line_problems):
            line_problems.append(_problem(line, "P2_AMOUNT_INVALID", "bloquant", "montant HT obligatoire et numérique"))
        elif amount is not None:
            if amount < 0:
                line_problems.append(_problem(line, "P3_AMOUNT_NEGATIVE", "avertissement", "montant HT négatif"))
            elif amount == 0:
                line_problems.append(_problem(line, "P3_AMOUNT_ZERO", "avertissement", "montant HT égal à zéro : aucune écriture générée"))

        # Le code analytique est facultatif pour une PCA.
        account = _account(_value(row, "Compte"))
        if account not in set(settings.allowed_revenue_accounts):
            line_problems.append(_problem(line, "P5_ACCOUNT_INVALID", "bloquant", "compte de produit non autorisé"))

        start_raw, end_raw = _value(row, "Date début"), _value(row, "Date fin")
        start, end = _date_or_none(start_raw), _date_or_none(end_raw)
        if start is None or end is None:
            line_problems.append(_problem(line, "P6_DATE_INVALID", "bloquant", "dates début et fin obligatoires et valides"))
        elif start > end:
            line_problems.append(_problem(line, "P7_PERIOD_REVERSED", "bloquant", "date début postérieure à la date fin"))

        if not invoice:
            line_problems.append(_problem(line, "P8_INVOICE_MISSING", "avertissement", "numéro de facture absent"))
        elif _invoice_multiple(invoice):
            line_problems.append(_problem(line, "P8_INVOICE_MULTIPLE", "avertissement", "plusieurs numéros de facture dans la cellule"))

        if start is not None and end is not None and start <= end:
            if end <= cutoff:
                line_problems.append(_problem(line, "P9_NO_PCA", "info", "période terminée à la clôture : sans PCA"))
            elif start > cutoff:
                line_problems.append(_problem(line, "P10_PCA_FULL", "info", "début après la clôture : PCA égal à 100 % du HT"))

        shared = invoice_clients.get(invoice.casefold(), []) if invoice and invoice.casefold() != "fae" else []
        other_lines = [other_line for other_line, other_client in shared if other_line != line and other_client.casefold() != client.casefold()]
        if other_lines:
            line_problems.append(_problem(line, "P11_INVOICE_SHARED", "avertissement",
                                          f"même numéro de facture que la/les ligne(s) {', '.join(map(str, other_lines))} pour un autre client"))

        if settings.check_invoice_month and invoice and _invoice_after_cutoff(invoice, cutoff):
            line_problems.append(_problem(line, "P12_INVOICE_AFTER_CUTOFF", "avertissement",
                                          "numéro de facture daté après la clôture"))

        duplicate_key = (client.casefold(), invoice.casefold(), amount,
                         _text(_value(row, "Code analytique")).casefold(), start, end)
        if duplicate_key in duplicate_keys:
            line_problems.append(_problem(line, "P13_DUPLICATE", "bloquant",
                                          f"doublon exact de la ligne {duplicate_keys[duplicate_key]}"))
        else:
            duplicate_keys[duplicate_key] = line

        computed = compute_row(row, cutoff)
        control_value = _value(row, "Contrôle")
        if control_value is not None and not _blank(control_value) and computed["pca_bilan"] is not None:
            try:
                control = parse_amount(control_value)
            except ValueError:
                control = None
            if control is None or abs(control - computed["pca_bilan"]) > settings.control_tolerance:
                line_problems.append(_problem(line, "P15_CONTROL_MISMATCH", "avertissement", "écart entre le PCA du fichier et le PCA recalculé"))

        blocking = any(item["severity"] == "bloquant" for item in line_problems)
        if blocking:
            status = "invalide"
        elif computed["pca_bilan"] is not None and computed["pca_bilan"] == Decimal("0.00"):
            status = "sans_pca"
        elif any(item["severity"] == "avertissement" for item in line_problems):
            status = "valide_avertissement"
        else:
            status = "valide"
        problems.extend(line_problems)
        statuses.append(status)

    status_series = pd.Series(statuses, index=frame.index, dtype="string")
    return ValidationResult(problems=problems, statuses=status_series,
                            has_blocking=any(item["severity"] == "bloquant" for item in problems))
