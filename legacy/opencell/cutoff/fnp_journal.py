"""Génération de l'écriture comptable FNP, sans dépendance à Streamlit."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal, DecimalException
from collections.abc import Mapping, Sequence
from typing import Any
import unicodedata

import pandas as pd

from .money import round_money, to_decimal
from .parsing import clean_text, parse_date
from .schema import (FNP_DEBT_ACCOUNT, FNP_JOURNAL_CODE, FNP_PIECE_LABEL_TEMPLATE,
                     FNP_PNL_CATEGORY, FNP_VAT_ACCOUNT, FNP_VAT_LABEL)

FNP_JOURNAL_COLUMNS = (
    "Date", "Code journal", "Numéro de compte", "Libellé de pièce",
    "Libellé de ligne", "Débit", "Crédit", "Famille de catégories",
    "Catégorie", "Ligne source",
)
PUBLISHABLE_STATUSES = frozenset(("valide", "valide_avertissement"))


@dataclass(frozen=True)
class FnpJournalConfig:
    """Paramètres comptables configurables sans changer les règles FNP."""

    journal_code: str = FNP_JOURNAL_CODE
    debt_account: str = FNP_DEBT_ACCOUNT
    vat_account: str = FNP_VAT_ACCOUNT
    pnl_category: str = FNP_PNL_CATEGORY
    vat_label: str = FNP_VAT_LABEL
    piece_label_template: str = FNP_PIECE_LABEL_TEMPLATE
    ignore_zero_amounts: bool = True
    debit_column: str = "Débit"
    credit_column: str = "Crédit"


def _settings(value: FnpJournalConfig | Mapping[str, Any] | None) -> FnpJournalConfig:
    if value is None:
        return FnpJournalConfig()
    if isinstance(value, FnpJournalConfig):
        return value
    return FnpJournalConfig(
        journal_code=str(value.get("journal_code", FNP_JOURNAL_CODE)),
        debt_account=str(value.get("debt_account", value.get("supplier_account", FNP_DEBT_ACCOUNT))),
        vat_account=str(value.get("vat_account", FNP_VAT_ACCOUNT)),
        pnl_category=str(value.get("pnl_category", FNP_PNL_CATEGORY)),
        vat_label=str(value.get("vat_label", FNP_VAT_LABEL)),
        piece_label_template=str(value.get("piece_label_template", FNP_PIECE_LABEL_TEMPLATE)),
        ignore_zero_amounts=bool(value.get("ignore_zero_amounts", value.get("omit_zero_amounts", True))),
        debit_column=str(value.get("debit_column", "Débit")),
        credit_column=str(value.get("credit_column", "Crédit")),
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
        if str(key).strip().casefold() in wanted:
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
           credit: Decimal | None, family: str | None, category: str | None,
           settings: FnpJournalConfig) -> dict[str, Any]:
    return {**common, "Numéro de compte": account,
            settings.debit_column: debit, settings.credit_column: credit,
            "Famille de catégories": family, "Catégorie": category}


def build_fnp_journal(
    frame: pd.DataFrame,
    date_cloture: date | str,
    statuts: Any,
    config: FnpJournalConfig | Mapping[str, Any] | None = None,
) -> pd.DataFrame:
    """Construit les trois blocs FNP et pose le garde-fou d'export."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour le journal FNP.")
    cutoff = _date(date_cloture)
    settings = _settings(config)
    has_blocking = bool(getattr(statuts, "has_blocking", False))
    retained: list[dict[str, Any]] = []
    excluded: list[int] = []

    for position, (index, series) in enumerate(frame.iterrows()):
        status, status_blocking = _status_values(statuts, index, position)
        has_blocking = has_blocking or status_blocking
        line = position + 1
        publishable = status in PUBLISHABLE_STATUSES or (
            status == "sans_fnp" and not settings.ignore_zero_amounts
        )
        if not publishable:
            excluded.append(line)
            continue
        row = series.to_dict()
        try:
            ht = to_decimal(_value(row, "Montant HT", "HT"))
            vat = to_decimal(_value(row, "TVA"))
            ttc = to_decimal(_value(row, "TTC"))
        except ValueError:
            ht = vat = ttc = None
        if ht is None or vat is None or ttc is None:
            has_blocking = True
            excluded.append(line)
            continue
        ht, vat, ttc = round_money(ht), round_money(vat), round_money(ttc)
        if settings.ignore_zero_amounts and ttc == Decimal("0.00"):
            excluded.append(line)
            continue
        account = _account(_value(row, "N° compte", "Compte", "Compte général"))
        description = clean_text(_value(row, "Description", "Libellé", "Libelle"))
        if not account or not description:
            has_blocking = True
            excluded.append(line)
            continue
        retained.append({"position": position, "line": _source_line(row, line),
                         "row": row, "ht": ht, "vat": vat, "ttc": ttc,
                         "account": account, "description": description,
                         "analytic": clean_text(_value(row, "Code analytique", "Analytique"))})

    piece = settings.piece_label_template.format(month=cutoff.month)
    blocks: list[dict[str, Any]] = []
    # Bloc 1 : crédit de la dette fournisseur 4081, un mouvement par ligne.
    for item in retained:
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": item["description"],
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, settings.debt_account, None, item["ttc"], None, None, settings))
    # Bloc 2 : débit des comptes de charge, dans le même ordre.
    for item in retained:
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": item["description"],
                  "Ligne source": item["line"]}
        blocks.append(_entry(common, item["account"], item["ht"], None,
                             settings.pnl_category, item["analytic"] or None, settings))
    # Bloc 3 : une seule TVA agrégée.
    total_vat = round_money(sum((item["vat"] for item in retained), Decimal("0")))
    if total_vat != Decimal("0.00"):
        common = {"Date": cutoff, "Code journal": settings.journal_code,
                  "Libellé de pièce": piece, "Libellé de ligne": settings.vat_label,
                  "Ligne source": None}
        blocks.append(_entry(common, settings.vat_account, total_vat, None, None, None, settings))

    columns = list(FNP_JOURNAL_COLUMNS)
    if settings.debit_column != "Débit":
        columns[5] = settings.debit_column
    if settings.credit_column != "Crédit":
        columns[6] = settings.credit_column
    journal = pd.DataFrame(blocks, columns=columns)
    if journal.empty:
        journal = pd.DataFrame({column: pd.Series(dtype="object") for column in columns})
    journal.attrs.update({"has_blocking": has_blocking, "export_allowed": not has_blocking,
                          "excluded_lines": excluded, "source_line_count": len(frame),
                          "retained_line_count": len(retained), "generated_line_count": len(journal),
                          "source_positions": [item["position"] for item in retained] * 2,
                          "debit_column": settings.debit_column,
                          "credit_column": settings.credit_column})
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
    if not isinstance(journal, pd.DataFrame):
        raise ValueError("Le journal doit être un DataFrame.")
    def _key(value: Any) -> str:
        return "".join(ch for ch in unicodedata.normalize("NFKD", str(value).casefold())
                       if not unicodedata.combining(ch)).replace(" ", "")
    debit_column = journal.attrs.get("debit_column") or next((c for c in journal if _key(c) == "debit"), None)
    credit_column = journal.attrs.get("credit_column") or next((c for c in journal if _key(c) == "credit"), None)
    if debit_column is None or credit_column is None:
        raise ValueError("Le journal doit contenir les colonnes Débit et Crédit.")
    debit, credit = _sum_decimal(journal, debit_column), _sum_decimal(journal, credit_column)
    difference = round_money(debit - credit)
    return {"total_debit": debit, "total_credit": credit, "ecart": difference,
            "equilibre": difference == Decimal("0.00")}


def journal_export_allowed(journal: pd.DataFrame) -> bool:
    """Retourne le garde-fou d'export posé par ``build_fnp_journal``."""
    return bool(journal.attrs.get("export_allowed", True))
