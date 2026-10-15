"""Import contrôlé d'un fichier de saisie FAE Excel ou CSV."""
from __future__ import annotations

from io import BytesIO, StringIO
from pathlib import Path
import re
from typing import Any

import pandas as pd

from .schema import FAE_COLUMNS, REQUIRED_COLUMNS, empty_fae_frame


class FaeImportError(ValueError):
    """Fichier FAE illisible ou structure métier incomplète."""


def _header_key(value: Any) -> str:
    text = str(value or "").replace("\xa0", " ").strip().casefold()
    text = re.sub(r"\s+", " ", text)
    return text.replace("º", "°")


_ALIASES = {
    "client": "Client", "customer": "Client",
    "libellé facture": "Libellé facture", "libelle facture": "Libellé facture", "invoice label": "Libellé facture",
    "montant ht": "Montant HT", "amount ex vat": "Montant HT", "ht": "Montant HT",
    "code analytique": "Code analytique", "code analytic": "Code analytique", "analytic code": "Code analytique",
    "tva %": "TVA %", "tva%": "TVA %", "vat %": "TVA %",
    "tva": "TVA", "vat": "TVA", "ttc": "TTC", "amount inc vat": "TTC",
    "n° compte": "N° compte", "n° de compte": "N° compte", "numero de compte": "N° compte", "numéro de compte": "N° compte", "account": "N° compte",
    "date début": "Date début", "date debut": "Date début", "start date": "Date début",
    "date fin": "Date fin", "end date": "Date fin",
    "date facturation anticipée": "Date facturation anticipée", "date facturation anticipee": "Date facturation anticipée",
    "invoice date": "Date facturation anticipée", "date de facturation": "Date facturation anticipée",
    "raisons": "Raisons", "reason": "Raisons", "actions": "Actions", "action": "Actions",
}


def _canonical(value: Any) -> str:
    key = _header_key(value)
    return _ALIASES.get(key, str(value or "").strip())


def _find_header(raw: pd.DataFrame) -> tuple[int, list[str]]:
    required = {_header_key(column) for column in REQUIRED_COLUMNS}
    for index, values in raw.iterrows():
        headers = [_canonical(value) for value in values.tolist()]
        if required.issubset({_header_key(header) for header in headers}):
            return int(index), headers
    raise FaeImportError("En-tête FAE introuvable : colonnes Client, Libellé facture, Montant HT et N° compte requises. Le code analytique est facultatif.")


def _read_excel(content: bytes, name: str, sheet_name: str | None) -> tuple[pd.DataFrame, str]:
    try:
        book = pd.ExcelFile(BytesIO(content), engine="openpyxl")
        sheets = book.sheet_names
        if not sheets:
            raise FaeImportError(f"Le classeur {name} ne contient aucune feuille.")
        if sheet_name is not None:
            if sheet_name not in sheets:
                raise FaeImportError(f"Feuille FAE introuvable dans {name} : {sheet_name}.")
            return pd.read_excel(book, sheet_name=sheet_name, header=None), str(sheet_name)

        # Priorité aux feuilles nommées FAE, puis analyse de toutes les autres.
        # Cela couvre les classeurs où la saisie est dans Feuil1, Input, etc.
        preferred = [sheet for sheet in sheets if _header_key(sheet).rstrip() in {"fae", "fae input"}]
        preferred += [sheet for sheet in sheets if "fae" in _header_key(sheet) and sheet not in preferred]
        candidates = preferred + [sheet for sheet in sheets if sheet not in preferred]
        for candidate in candidates:
            raw = pd.read_excel(book, sheet_name=candidate, header=None)
            try:
                _find_header(raw)
            except FaeImportError:
                continue
            return raw, str(candidate)
        raise FaeImportError(
            f"Aucun tableau FAE détecté dans {name} : les feuilles ont été analysées, "
            "mais aucune ne contient les colonnes obligatoires."
        )
    except FaeImportError:
        raise
    except Exception as exc:
        raise FaeImportError(f"Impossible de lire le fichier Excel {name} : {exc}") from exc


def _read_csv(content: bytes, name: str) -> tuple[pd.DataFrame, str]:
    try:
        raw = pd.read_csv(BytesIO(content), sep=None, engine="python", header=None, encoding="utf-8-sig")
        return raw, "CSV"
    except Exception as exc:
        raise FaeImportError(f"Impossible de lire le fichier CSV {name} : {exc}") from exc


def load_fae_upload(content: bytes, name: str, *, sheet_name: str | None = None) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Charge et normalise une saisie FAE ; les calculs sont faits par ``fae.py``."""
    if not content:
        raise FaeImportError("Le fichier FAE est vide.")
    suffix = Path(name).suffix.casefold()
    raw, source_sheet = _read_excel(content, name, sheet_name) if suffix in {".xlsx", ".xlsm"} else _read_csv(content, name) if suffix == ".csv" else (None, "")
    if raw is None:
        raise FaeImportError("Format non pris en charge : utilisez un fichier .xlsx ou .csv.")
    header_row, headers = _find_header(raw)
    if len(headers) != len(set(headers)):
        duplicates = sorted({header for header in headers if headers.count(header) > 1 and header})
        raise FaeImportError(f"Colonnes FAE dupliquées : {', '.join(duplicates)}.")
    data = raw.iloc[header_row + 1:].copy()
    data.columns = headers
    data = data.loc[:, [column for column in data.columns if column]]
    client_column = next(column for column in data.columns if _header_key(column) == "client")
    total_mask = data[client_column].astype("string").str.strip().str.casefold().str.startswith("total")
    total_positions = total_mask[total_mask].index.tolist()
    if total_positions:
        data = data.loc[:total_positions[0] - 1]
    data = data.dropna(how="all").reset_index(drop=True)
    missing = [column for column in REQUIRED_COLUMNS if column not in data.columns]
    if missing:
        raise FaeImportError(f"Colonnes obligatoires absentes : {', '.join(missing)}.")
    for column in FAE_COLUMNS:
        if column not in data.columns:
            data[column] = pd.Series([None] * len(data), index=data.index)
    custom = [column for column in data.columns if column not in FAE_COLUMNS]
    ordered = data.loc[:, [*FAE_COLUMNS, *custom]]
    # Les colonnes d'identification restent éditables comme texte, même si
    # Excel les a typées en entier (ex. N° compte = 706). Cela évite un conflit
    # entre le schéma pandas et la configuration TextColumn de Streamlit.
    for column in ("Client", "Libellé facture", "Code analytique", "N° compte", "Raisons", "Actions"):
        ordered[column] = ordered[column].map(
            lambda value: None if pd.isna(value) else str(value).strip()
        ).astype("string")
    for column in ("Date début", "Date fin", "Date facturation anticipée"):
        ordered[column] = pd.to_datetime(ordered[column], errors="coerce", format="mixed", dayfirst=True)
    return ordered, {"source_name": name, "source_sheet": source_sheet, "header_row": header_row + 1,
                     "source_rows": len(ordered), "custom_columns": custom}


def explain_import_error(exc: Exception) -> str:
    """Transforme une erreur technique d'import en message actionnable pour l'UI."""
    reason = str(exc)
    if "Format non pris en charge" in reason:
        solution = "Utilisez un fichier .xlsx, .xlsm ou .csv contenant la saisie FAE."
    elif "Aucun tableau FAE détecté" in reason or "En-tête FAE introuvable" in reason:
        solution = "Vérifiez qu'une feuille contient les colonnes Client, Montant HT, Code analytique et N° compte, avec une ligne d'en-tête."
    elif "Colonnes FAE dupliquées" in reason:
        solution = "Renommez ou supprimez les colonnes en double dans la ligne d'en-tête, puis réimportez le fichier."
    elif "Feuille FAE introuvable" in reason:
        solution = "Sélectionnez une feuille existante contenant le tableau FAE, ou laissez la détection automatique analyser le classeur."
    elif "fichier Excel" in reason or "fichier CSV" in reason:
        solution = "Fermez le fichier dans Excel, vérifiez qu'il est lisible, puis réessayez avec une copie .xlsx ou .csv."
    else:
        solution = "Corrigez le fichier selon le modèle FAE, puis réessayez l'import."
    return f"Import impossible.\n\nRaison : {reason}\n\nSolution : {solution}"
