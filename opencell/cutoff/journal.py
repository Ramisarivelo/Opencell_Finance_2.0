"""Génération de l'écriture comptable FAE, sans dépendance à Streamlit."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from collections.abc import Mapping, Sequence
from typing import Any

import pandas as pd

from .fae import round_money, to_decimal
from .referentiel import normalize_client
from .schema import ACCOUNT_FAE_RECEIVABLE, ACCOUNT_FAE_VAT, JOURNAL_CODE, PNL_CATEGORY

JOURNAL_COLUMNS = (
    "Date", "Code journal", "Numéro de compte", "Libellé de pièce", "Libellé de ligne",
    "Débit", "Crédit", "Famille de catégories", "Catégorie", "Ligne source",
)
PUBLISHABLE_STATUSES = frozenset(("valide", "valide_avertissement"))


@dataclass(frozen=True)
class JournalConfig:
    """Paramètres comptables modifiables sans changer la génération."""

    journal_code: str = JOURNAL_CODE
    receivable_account: str = ACCOUNT_FAE_RECEIVABLE
    vat_account: str = ACCOUNT_FAE_VAT
    omit_zero_vat: bool = True


def _settings(value: JournalConfig | Mapping[str, Any] | None) -> JournalConfig:
    if value is None:
        return JournalConfig()
    if isinstance(value, JournalConfig):
        return value
    return JournalConfig(
        journal_code=str(value.get("journal_code", JOURNAL_CODE)),
        receivable_account=str(value.get("receivable_account", ACCOUNT_FAE_RECEIVABLE)),
        vat_account=str(value.get("vat_account", ACCOUNT_FAE_VAT)),
        omit_zero_vat=bool(value.get("omit_zero_vat", True)),
    )


def _date(value: Any) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value or "").strip()
    if not text:
        raise ValueError("La date de clôture est obligatoire.")
    parsed = pd.to_datetime(text, errors="coerce", dayfirst=not text[:4].isdigit())
    if pd.isna(parsed):
        raise ValueError(f"Date de clôture illisible : {value!r}.")
    return parsed.date()


def _account(value: Any) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    try:
        number = to_decimal(value)
        if number is not None and number == number.to_integral_value():
            return str(int(number))
    except ValueError:
        pass
    return str(value).strip()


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


def _line_label(row: Mapping[str, Any]) -> str:
    client = normalize_client(row.get("Client"))[:6].strip()
    label = str(row.get("Libellé facture") or "").strip()
    return f"{client} {label}".strip()


def _entry(common: dict[str, Any], account: str, debit: Decimal | None, credit: Decimal | None,
           family: str | None, category: str | None) -> dict[str, Any]:
    return {**common, "Numéro de compte": account, "Débit": debit, "Crédit": credit,
            "Famille de catégories": family, "Catégorie": category}


def build_fae_journal(
    frame: pd.DataFrame,
    date_cloture: date | datetime | str,
    statuts: Any,
    config: JournalConfig | Mapping[str, Any] | None = None,
) -> pd.DataFrame:
    """Construit les trois blocs comptables dans l'ordre du classeur de référence.

    Les lignes valides sont prévisualisées même si ``statuts.has_blocking`` est
    vrai. Dans ce cas, les attributs ``has_blocking=True`` et
    ``export_allowed=False`` sont posés sur le DataFrame afin que l'interface
    interdise l'export sans masquer l'aperçu.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour le journal FAE.")
    cutoff = _date(date_cloture)
    settings = _settings(config)
    retained: list[dict[str, Any]] = []
    has_blocking = bool(getattr(statuts, "has_blocking", False))
    excluded_lines: list[int] = []
    for position, (index, series) in enumerate(frame.iterrows()):
        status, status_blocking = _status_values(statuts, index, position)
        has_blocking = has_blocking or status_blocking
        line = position + 1
        if status not in PUBLISHABLE_STATUSES:
            if status in {"exclue", "invalide"}:
                excluded_lines.append(line)
            continue
        row = series.to_dict()
        ht = to_decimal(row.get("Montant HT"))
        vat = to_decimal(row.get("TVA"))
        ttc = to_decimal(row.get("TTC"))
        if ht is None or vat is None or ttc is None:
            raise ValueError(f"Ligne {line} valide mais montant HT/TVA/TTC absent.")
        account = _account(row.get("N° compte"))
        if not account:
            raise ValueError(f"Ligne {line} valide mais numéro de compte absent.")
        retained.append({"line": line, "row": row, "ht": round_money(ht),
                         "vat": round_money(vat), "ttc": round_money(ttc), "account": account})

    piece = f"FAE {cutoff.month}"
    blocks: list[dict[str, Any]] = []
    for item in retained:
        row = item["row"]
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": _line_label(row),
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, item["account"], None, item["ht"], PNL_CATEGORY,
                             str(row.get("Code analytique") or "").strip() or None))
    for item in retained:
        row = item["row"]
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": _line_label(row),
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, settings.receivable_account, item["ttc"], None, None, None))
    for item in retained:
        row = item["row"]
        if settings.omit_zero_vat and item["vat"] == 0:
            continue
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": _line_label(row),
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, settings.vat_account, None, item["vat"], None, None))

    journal = pd.DataFrame(blocks, columns=JOURNAL_COLUMNS)
    if journal.empty:
        journal = pd.DataFrame({column: pd.Series(dtype="object") for column in JOURNAL_COLUMNS})
    journal.attrs["has_blocking"] = has_blocking
    journal.attrs["export_allowed"] = not has_blocking
    journal.attrs["excluded_lines"] = excluded_lines
    journal.attrs["source_line_count"] = len(frame)
    journal.attrs["generated_line_count"] = len(journal)
    return journal


def _sum_decimal(journal: pd.DataFrame, column: str) -> Decimal:
    total = Decimal("0")
    for value in journal[column].tolist():
        decimal = to_decimal(value)
        if decimal is not None:
            total += decimal
    return round_money(total)


def check_balance(journal: pd.DataFrame) -> dict[str, Any]:
    """Contrôle l'équilibre de toute l'écriture avec des Decimal."""
    if not isinstance(journal, pd.DataFrame) or not {"Débit", "Crédit"}.issubset(journal.columns):
        raise ValueError("Le journal doit contenir les colonnes Débit et Crédit.")
    debit = _sum_decimal(journal, "Débit")
    credit = _sum_decimal(journal, "Crédit")
    difference = round_money(debit - credit)
    return {"total_debit": debit, "total_credit": credit,
            "ecart": difference, "equilibre": difference == Decimal("0.00")}


def journal_export_allowed(journal: pd.DataFrame) -> bool:
    """Retourne le garde-fou d'export posé par ``build_fae_journal``."""
    return bool(journal.attrs.get("export_allowed", True))
