"""Génération de l'écriture comptable CCA, indépendante de Streamlit."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from collections.abc import Mapping, Sequence
from typing import Any

import pandas as pd

from .money import round_money, to_decimal
from .parsing import clean_text, parse_date
from .schema import CCA_ACCOUNT, CCA_JOURNAL_CODE, CCA_PIECE_LABEL_TEMPLATE, CCA_PNL_CATEGORY

CCA_JOURNAL_COLUMNS = (
    "Date", "Code journal", "Numéro de compte", "Libellé de pièce", "Libellé de ligne",
    "Débit", "Crédit", "Famille de catégories", "Catégorie", "Ligne source",
)
PUBLISHABLE_STATUSES = frozenset(("valide", "valide_avertissement"))


@dataclass(frozen=True)
class CcaJournalConfig:
    """Paramètres comptables CCA modifiables sans toucher au moteur."""

    journal_code: str = CCA_JOURNAL_CODE
    cca_account: str = CCA_ACCOUNT
    pnl_category: str = CCA_PNL_CATEGORY
    ignore_zero_cca: bool = True
    piece_label_template: str = CCA_PIECE_LABEL_TEMPLATE


def _settings(value: CcaJournalConfig | Mapping[str, Any] | None) -> CcaJournalConfig:
    if value is None:
        return CcaJournalConfig()
    if isinstance(value, CcaJournalConfig):
        return value
    return CcaJournalConfig(
        journal_code=str(value.get("journal_code", CCA_JOURNAL_CODE)),
        cca_account=str(value.get("cca_account", value.get("account_cca", CCA_ACCOUNT))),
        pnl_category=str(value.get("pnl_category", CCA_PNL_CATEGORY)),
        ignore_zero_cca=bool(value.get("ignore_zero_cca", value.get("omit_zero_cca", True))),
        piece_label_template=str(value.get("piece_label_template", CCA_PIECE_LABEL_TEMPLATE)),
    )


def _date(value: Any) -> date:
    parsed = parse_date(value)
    if parsed is None:
        raise ValueError("La date de clôture est obligatoire.")
    return parsed


def _value(row: Mapping[str, Any], *names: str) -> Any:
    for name in names:
        if name in row:
            return row[name]
    wanted = {name.casefold() for name in names}
    for key, value in row.items():
        if str(key).casefold() in wanted:
            return value
    return None


def _account(value: Any) -> str:
    if value is None or value is pd.NA or value is pd.NaT:
        return ""
    try:
        number = to_decimal(value)
        if number is not None and number == number.to_integral_value():
            return str(int(number))
    except ValueError:
        pass
    return clean_text(value)


def _status_values(statuts: Any, index: Any, position: int) -> tuple[str, bool]:
    has_blocking = bool(getattr(statuts, "has_blocking", False))
    values = getattr(statuts, "statuses", statuts)
    if isinstance(values, pd.Series):
        value = values.loc[index] if index in values.index else values.iloc[position]
    elif isinstance(values, Sequence) and not isinstance(values, (str, bytes)):
        value = values[position]
    else:
        raise TypeError("statuts doit être une ValidationResult, une Series ou une séquence.")
    return ("" if value is None or pd.isna(value) else str(value), has_blocking)


def _source_line(row: Mapping[str, Any], fallback: int) -> Any:
    value = _value(row, "Ligne fichier")
    if value is None or value is pd.NA or value is pd.NaT or not str(value).strip():
        return fallback
    try:
        number = to_decimal(value)
        if number is not None and number == number.to_integral_value():
            return int(number)
    except ValueError:
        pass
    return value


def _entry(common: dict[str, Any], account: str, debit: Decimal | None,
           credit: Decimal | None, family: str | None,
           category: str | None) -> dict[str, Any]:
    return {**common, "Numéro de compte": account, "Débit": debit,
            "Crédit": credit, "Famille de catégories": family,
            "Catégorie": category}


def build_cca_journal(
    frame: pd.DataFrame,
    date_cloture: date | datetime | str,
    statuts: Any,
    config: CcaJournalConfig | Mapping[str, Any] | None = None,
) -> pd.DataFrame:
    """Construit les deux blocs CCA et pose le garde-fou d'export.

    Les lignes publiables restent visibles même si une autre ligne est
    bloquante. L'attribut ``export_allowed`` interdit alors tout export
    partiel silencieux.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour le journal CCA.")
    cutoff = _date(date_cloture)
    settings = _settings(config)
    has_blocking = bool(getattr(statuts, "has_blocking", False))
    retained: list[dict[str, Any]] = []
    excluded_lines: list[int] = []

    for position, (index, series) in enumerate(frame.iterrows()):
        status, status_blocking = _status_values(statuts, index, position)
        has_blocking = has_blocking or status_blocking
        line = position + 1
        publishable = status in PUBLISHABLE_STATUSES or (
            status == "sans_cca" and not settings.ignore_zero_cca
        )
        if not publishable:
            excluded_lines.append(line)
            continue
        row = series.to_dict()
        try:
            cca = to_decimal(_value(row, "CCA"))
        except ValueError:
            cca = None
        if cca is None:
            has_blocking = True
            excluded_lines.append(line)
            continue
        cca = round_money(cca)
        if settings.ignore_zero_cca and cca == Decimal("0.00"):
            excluded_lines.append(line)
            continue
        account = _account(_value(row, "N° compte", "Compte", "Compte général"))
        supplier = clean_text(_value(row, "Fournisseur", "Fournisseurs"))
        analytic = clean_text(_value(row, "Analytique", "Code analytique"))
        if not account or not supplier:
            has_blocking = True
            excluded_lines.append(line)
            continue
        retained.append({
            "position": position,
            "line": _source_line(row, line),
            "account": account,
            "supplier": supplier,
            "analytic": analytic,
            "cca": cca,
        })

    piece = settings.piece_label_template.format(month=cutoff.month)
    blocks: list[dict[str, Any]] = []
    # Bloc 1 : crédit des comptes de charge.
    for item in retained:
        common = {
            "Date": cutoff, "Code journal": settings.journal_code,
            "Libellé de pièce": piece, "Libellé de ligne": item["supplier"],
            "Ligne source": item["line"],
        }
        blocks.append(_entry(common, item["account"], None, item["cca"],
                             settings.pnl_category, item["analytic"] or None))
    # Bloc 2 : débit de l'actif CCA.
    for item in retained:
        common = {
            "Date": cutoff, "Code journal": settings.journal_code,
            "Libellé de pièce": piece, "Libellé de ligne": item["supplier"],
            "Ligne source": item["line"],
        }
        blocks.append(_entry(common, settings.cca_account, item["cca"], None, None, None))

    journal = pd.DataFrame(blocks, columns=CCA_JOURNAL_COLUMNS)
    if journal.empty:
        journal = pd.DataFrame({column: pd.Series(dtype="object") for column in CCA_JOURNAL_COLUMNS})
    journal.attrs["has_blocking"] = has_blocking
    journal.attrs["export_allowed"] = not has_blocking
    journal.attrs["excluded_lines"] = excluded_lines
    journal.attrs["source_line_count"] = len(frame)
    journal.attrs["retained_line_count"] = len(retained)
    journal.attrs["generated_line_count"] = len(journal)
    journal.attrs["source_positions"] = [item["position"] for item in retained] * 2
    return journal


def _sum_decimal(journal: pd.DataFrame, column: str) -> Decimal:
    total = Decimal("0")
    for value in journal[column].tolist():
        number = to_decimal(value)
        if number is not None:
            total += number
    return round_money(total)


def check_balance(journal: pd.DataFrame) -> dict[str, Any]:
    """Contrôle l'équilibre de toute l'écriture avec ``Decimal``."""
    if not isinstance(journal, pd.DataFrame) or not {"Débit", "Crédit"}.issubset(journal.columns):
        raise ValueError("Le journal doit contenir les colonnes Débit et Crédit.")
    debit = _sum_decimal(journal, "Débit")
    credit = _sum_decimal(journal, "Crédit")
    difference = round_money(debit - credit)
    return {"total_debit": debit, "total_credit": credit,
            "ecart": difference, "equilibre": difference == Decimal("0.00")}


def journal_export_allowed(journal: pd.DataFrame) -> bool:
    """Retourne le garde-fou d'export posé par ``build_cca_journal``."""
    return bool(journal.attrs.get("export_allowed", True))

