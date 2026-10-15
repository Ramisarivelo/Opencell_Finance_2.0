"""Génération de l'écriture comptable PCA, sans dépendance à Streamlit."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from collections.abc import Mapping, Sequence
from typing import Any

import pandas as pd

from .money import round_money, to_decimal
from .parsing import clean_text, parse_date
from .schema import ACCOUNT_PCA, JOURNAL_CODE, PNL_CATEGORY, pca_line_label, pca_piece_label

PCA_JOURNAL_COLUMNS = (
    "Date", "Code journal", "Numéro de compte", "Libellé de pièce", "Libellé de ligne",
    "Débit", "Crédit", "Famille de catégories", "Catégorie", "Ligne source",
)
PUBLISHABLE_STATUSES = frozenset(("valide", "valide_avertissement"))


@dataclass(frozen=True)
class PcaJournalConfig:
    """Paramètres comptables PCA modifiables sans modifier le moteur."""

    journal_code: str = JOURNAL_CODE
    pca_account: str = ACCOUNT_PCA
    pnl_category: str = PNL_CATEGORY
    ignore_zero_pca: bool = True
    format_excel: bool = False


def _settings(value: PcaJournalConfig | Mapping[str, Any] | None) -> PcaJournalConfig:
    if value is None:
        return PcaJournalConfig()
    if isinstance(value, PcaJournalConfig):
        return value
    return PcaJournalConfig(
        journal_code=str(value.get("journal_code", JOURNAL_CODE)),
        pca_account=str(value.get("pca_account", value.get("account_pca", ACCOUNT_PCA))),
        pnl_category=str(value.get("pnl_category", PNL_CATEGORY)),
        ignore_zero_pca=bool(value.get("ignore_zero_pca", value.get("omit_zero_pca", True))),
        format_excel=bool(value.get("format_excel", False)),
    )


def _date(value: Any) -> date:
    parsed = parse_date(value)
    if parsed is None:
        raise ValueError("La date de clôture est obligatoire.")
    return parsed


def _value(row: Mapping[str, Any], column: str) -> Any:
    if column in row:
        return row[column]
    target = column.casefold()
    for key, value in row.items():
        if str(key).casefold() == target:
            return value
    return None


def _account(value: Any) -> str:
    if value is None:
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
    if value is None or (isinstance(value, float) and pd.isna(value)) or not str(value).strip():
        return fallback
    try:
        number = to_decimal(value)
        if number is not None and number == number.to_integral_value():
            return int(number)
    except ValueError:
        pass
    return value


def _entry(common: dict[str, Any], account: str, debit: Decimal | None, credit: Decimal | None,
           family: str | None, category: str | None) -> dict[str, Any]:
    return {**common, "Numéro de compte": account, "Débit": debit, "Crédit": credit,
            "Famille de catégories": family, "Catégorie": category}


def build_pca_journal(
    frame: pd.DataFrame,
    date_cloture: date | datetime | str,
    statuts: Any,
    config: PcaJournalConfig | Mapping[str, Any] | None = None,
) -> pd.DataFrame:
    """Construit les deux blocs PCA et expose le garde-fou d'export dans attrs.

    Les lignes valides sont prévisualisées même si une autre ligne est
    bloquante. Cette situation est signalée par ``has_blocking`` et
    ``export_allowed=False`` ; elle ne devient donc jamais un export partiel
    silencieux.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour le journal PCA.")
    cutoff = _date(date_cloture)
    settings = _settings(config)
    has_blocking = bool(getattr(statuts, "has_blocking", False))
    retained: list[dict[str, Any]] = []
    excluded_lines: list[int] = []
    for position, (index, series) in enumerate(frame.iterrows()):
        status, status_blocking = _status_values(statuts, index, position)
        has_blocking = has_blocking or status_blocking
        line = position + 1
        publishable = status in PUBLISHABLE_STATUSES or (status == "sans_pca" and not settings.ignore_zero_pca)
        if not publishable:
            excluded_lines.append(line)
            continue
        row = series.to_dict()
        pca = to_decimal(_value(row, "PCA bilan"))
        if pca is None:
            # Une ligne annoncée valide sans montant calculé est incohérente.
            has_blocking = True
            excluded_lines.append(line)
            continue
        pca = round_money(pca)
        if settings.ignore_zero_pca and pca == Decimal("0.00"):
            excluded_lines.append(line)
            continue
        account = _account(_value(row, "Compte"))
        if not account:
            has_blocking = True
            excluded_lines.append(line)
            continue
        client = _value(row, "Client")
        client = "" if client is None or pd.isna(client) else clean_text(client)
        invoice = _value(row, "N° facture")
        invoice = "" if invoice is None or pd.isna(invoice) else clean_text(invoice)
        label = pca_line_label(client, invoice, format_excel=settings.format_excel)
        retained.append({
            "position": position, "line": _source_line(row, line), "row": row, "pca": pca,
            "account": account, "label": label,
        })

    piece = pca_piece_label(cutoff.month)
    blocks: list[dict[str, Any]] = []
    for item in retained:
        row = item["row"]
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": item["label"],
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, item["account"], item["pca"], None,
                             settings.pnl_category,
                             clean_text(_value(row, "Code analytique")) or None))
    for item in retained:
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": item["label"],
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, settings.pca_account, None, item["pca"], None, None))

    journal = pd.DataFrame(blocks, columns=PCA_JOURNAL_COLUMNS)
    if journal.empty:
        journal = pd.DataFrame({column: pd.Series(dtype="object") for column in PCA_JOURNAL_COLUMNS})
    journal.attrs["has_blocking"] = has_blocking
    journal.attrs["export_allowed"] = not has_blocking
    journal.attrs["excluded_lines"] = excluded_lines
    journal.attrs["source_line_count"] = len(frame)
    journal.attrs["generated_line_count"] = len(journal)
    journal.attrs["retained_line_count"] = len(retained)
    # Position unique dans la grille : deux fichiers peuvent partager un numéro de ligne.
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
    """Contrôle l'équilibre de toute l'écriture en Decimal."""
    if not isinstance(journal, pd.DataFrame) or not {"Débit", "Crédit"}.issubset(journal.columns):
        raise ValueError("Le journal doit contenir les colonnes Débit et Crédit.")
    debit = _sum_decimal(journal, "Débit")
    credit = _sum_decimal(journal, "Crédit")
    difference = round_money(debit - credit)
    return {"total_debit": debit, "total_credit": credit,
            "ecart": difference, "equilibre": difference == Decimal("0.00")}


def journal_export_allowed(journal: pd.DataFrame) -> bool:
    """Retourne le garde-fou d'export posé par ``build_pca_journal``."""
    return bool(journal.attrs.get("export_allowed", True))
