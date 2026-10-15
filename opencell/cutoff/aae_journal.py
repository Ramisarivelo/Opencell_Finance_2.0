"""Génération de l'écriture comptable des avoirs à établir (AAE).

Le moteur produit trois blocs dans l'ordre du guide : débit du produit,
crédit du compte 419800, puis débit de TVA 445871. Il ne dépend pas de
Streamlit et conserve un garde-fou d'export dans ``DataFrame.attrs``.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from collections.abc import Mapping, Sequence
from typing import Any

import pandas as pd

from .money import round_money, to_decimal
from .parsing import clean_text, parse_date
from .schema import (
    AAE_JOURNAL_CODE, AAE_LABEL_SEPARATOR, AAE_EXCEL_LABEL_SEPARATOR,
    AAE_PNL_CATEGORY, AAE_PIECE_LABEL_TEMPLATE,
    ACCOUNT_AAE_RECEIVABLE, ACCOUNT_AAE_VAT,
)

JOURNAL_COLUMNS = (
    "Date", "Code journal", "Numéro de compte", "Libellé de pièce",
    "Libellé de ligne", "Débit", "Crédit", "Famille de catégories",
    "Catégorie", "Ligne source",
)
EXCEL_AAE_COLUMNS = (
    "Date", "Code journal", "Compte général", "Numéro pièce",
    "Libellé mouvement", "Montant D", "Montant C",
    "Famille de catégories", "Catégorie", "Ligne source",
)
PUBLISHABLE_STATUSES = frozenset(("valide", "valide_avertissement"))


@dataclass(frozen=True)
class AaeJournalConfig:
    """Paramètres comptables AAE modifiables sans toucher aux règles."""

    journal_code: str = AAE_JOURNAL_CODE
    receivable_account: str = ACCOUNT_AAE_RECEIVABLE
    vat_account: str = ACCOUNT_AAE_VAT
    pnl_category: str = AAE_PNL_CATEGORY
    omit_zero_vat: bool = True
    format_excel: bool = False
    excel_column_names: bool = False


def _settings(value: AaeJournalConfig | Mapping[str, Any] | None) -> AaeJournalConfig:
    if value is None:
        return AaeJournalConfig()
    if isinstance(value, AaeJournalConfig):
        return value
    return AaeJournalConfig(
        journal_code=str(value.get("journal_code", AAE_JOURNAL_CODE)),
        receivable_account=str(value.get("receivable_account", ACCOUNT_AAE_RECEIVABLE)),
        vat_account=str(value.get("vat_account", ACCOUNT_AAE_VAT)),
        pnl_category=str(value.get("pnl_category", AAE_PNL_CATEGORY)),
        omit_zero_vat=bool(value.get("omit_zero_vat", value.get("omit_zero_tva", True))),
        format_excel=bool(value.get("format_excel", False)),
        excel_column_names=bool(value.get("excel_column_names", value.get("excel_names", False))),
    )


def _date(value: Any) -> date:
    parsed = parse_date(value)
    if parsed is None:
        raise ValueError("La date de clôture est obligatoire.")
    return parsed


def _account(value: Any) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    try:
        number = to_decimal(value)
        if number is not None and number == number.to_integral_value():
            return str(int(number))
    except ValueError:
        pass
    return clean_text(value)


def _value(row: Mapping[str, Any], *names: str) -> Any:
    for name in names:
        if name in row:
            return row[name]
    wanted = {name.casefold() for name in names}
    for key, value in row.items():
        if str(key).casefold() in wanted:
            return value
    return None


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
    if value is None or (isinstance(value, float) and pd.isna(value)) or not str(value).strip():
        return fallback
    try:
        number = to_decimal(value)
        if number is not None and number == number.to_integral_value():
            return int(number)
    except ValueError:
        pass
    return value


def _line_label(row: Mapping[str, Any], *, format_excel: bool) -> str:
    client = clean_text(_value(row, "Client"))[:12].strip()
    label = clean_text(_value(row, "Libellé facture", "Libelle facture"))
    separator = AAE_EXCEL_LABEL_SEPARATOR if format_excel else AAE_LABEL_SEPARATOR
    if not label:
        return client
    return f"{client}{separator}{label}" if client else label


def _entry(common: dict[str, Any], account: str, debit: Decimal | None,
           credit: Decimal | None, family: str | None,
           category: str | None) -> dict[str, Any]:
    return {**common, "Numéro de compte": account, "Débit": debit,
            "Crédit": credit, "Famille de catégories": family,
            "Catégorie": category}


def build_aae_journal(
    frame: pd.DataFrame,
    date_cloture: date | datetime | str,
    statuts: Any,
    config: AaeJournalConfig | Mapping[str, Any] | None = None,
) -> pd.DataFrame:
    """Construit les trois blocs AAE pour les lignes valides uniquement.

    Les lignes valides sont prévisualisées même si une autre ligne est
    invalide ; ``export_allowed`` vaut alors ``False`` pour interdire un
    export partiel silencieux.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour le journal AAE.")
    cutoff = _date(date_cloture)
    settings = _settings(config)
    has_blocking = bool(getattr(statuts, "has_blocking", False))
    retained: list[dict[str, Any]] = []
    excluded_lines: list[int] = []

    for position, (index, series) in enumerate(frame.iterrows()):
        status, status_blocking = _status_values(statuts, index, position)
        has_blocking = has_blocking or status_blocking
        line = position + 1
        if status not in PUBLISHABLE_STATUSES:
            excluded_lines.append(line)
            continue
        row = series.to_dict()
        ht = to_decimal(_value(row, "Montant HT"))
        vat = to_decimal(_value(row, "TVA"))
        ttc = to_decimal(_value(row, "TTC"))
        if ht is None or vat is None or ttc is None:
            has_blocking = True
            excluded_lines.append(line)
            continue
        ht, vat, ttc = round_money(ht), round_money(vat), round_money(ttc)
        if ht == Decimal("0.00"):
            excluded_lines.append(line)
            continue
        account = _account(_value(row, "N° compte", "Compte", "Compte général"))
        if not account:
            has_blocking = True
            excluded_lines.append(line)
            continue
        retained.append({"position": position, "line": _source_line(row, line),
                         "row": row, "ht": ht, "vat": vat, "ttc": ttc,
                         "account": account, "label": _line_label(row, format_excel=settings.format_excel)})

    piece = AAE_PIECE_LABEL_TEMPLATE.format(month=cutoff.month)
    blocks: list[dict[str, Any]] = []
    # Bloc 1 : débit des comptes de produit.
    for item in retained:
        row = item["row"]
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": item["label"],
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, item["account"], item["ht"], None,
                             settings.pnl_category,
                             clean_text(_value(row, "Code analytique", "Analytique")) or None))
    # Bloc 2 : crédit de la dette envers le client.
    for item in retained:
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": item["label"],
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, settings.receivable_account, None,
                             item["ttc"], None, None))
    # Bloc 3 : débit de TVA, omis à zéro par défaut.
    for item in retained:
        if settings.omit_zero_vat and item["vat"] == Decimal("0.00"):
            continue
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": item["label"],
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, settings.vat_account, item["vat"], None, None, None))

    journal = pd.DataFrame(blocks, columns=JOURNAL_COLUMNS)
    if journal.empty:
        journal = pd.DataFrame({column: pd.Series(dtype="object") for column in JOURNAL_COLUMNS})
    if settings.excel_column_names:
        journal = journal.rename(columns=dict(zip(JOURNAL_COLUMNS, EXCEL_AAE_COLUMNS)))
        journal = journal.loc[:, list(EXCEL_AAE_COLUMNS)]
    journal.attrs["has_blocking"] = has_blocking
    journal.attrs["export_allowed"] = not has_blocking
    journal.attrs["excluded_lines"] = excluded_lines
    journal.attrs["source_line_count"] = len(frame)
    journal.attrs["retained_line_count"] = len(retained)
    journal.attrs["generated_line_count"] = len(journal)
    # Les trois blocs n'ont pas forcément la même longueur : la TVA nulle
    # ne génère pas de ligne 445871 lorsque l'option par défaut est active.
    journal.attrs["source_positions"] = (
        [item["position"] for item in retained]
        + [item["position"] for item in retained]
        + [item["position"] for item in retained
           if not (settings.omit_zero_vat and item["vat"] == Decimal("0.00"))]
    )
    return journal


def _sum_decimal(journal: pd.DataFrame, column: str) -> Decimal:
    total = Decimal("0")
    for value in journal[column].tolist():
        number = to_decimal(value)
        if number is not None:
            total += number
    return round_money(total)


def check_balance(journal: pd.DataFrame) -> dict[str, Any]:
    """Contrôle l'équilibre de toute l'écriture avec Decimal."""
    if not isinstance(journal, pd.DataFrame):
        raise ValueError("Le journal doit être un DataFrame.")
    debit_column = "Débit" if "Débit" in journal.columns else "Montant D"
    credit_column = "Crédit" if "Crédit" in journal.columns else "Montant C"
    if not {debit_column, credit_column}.issubset(journal.columns):
        raise ValueError("Le journal doit contenir les colonnes Débit/Crédit ou Montant D/Montant C.")
    debit, credit = _sum_decimal(journal, debit_column), _sum_decimal(journal, credit_column)
    difference = round_money(debit - credit)
    return {"total_debit": debit, "total_credit": credit, "ecart": difference,
            "equilibre": difference == Decimal("0.00")}


def journal_export_allowed(journal: pd.DataFrame) -> bool:
    """Retourne le garde-fou d'export posé par ``build_aae_journal``."""
    return bool(journal.attrs.get("export_allowed", True))
