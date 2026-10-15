"""Chargement local des lignes Pennylane dans les grilles de cut-off.

Ce module ne fait aucun appel réseau et ne déclenche aucune génération
comptable. Il fournit des opérations pures et testables pour la tâche 6.
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
import hashlib
import json
from typing import Any, Iterable
import pandas as pd


SYNC_STATUS_COLUMN = "Statut synchronisation"
SOURCE_ID_COLUMN = "pennylane_entry_id"
SOURCE_HASH_COLUMN = "source_row_hash"
CURRENT_HASH_COLUMN = "current_row_hash"
GRID_METADATA_COLUMNS = ("Source", "Ligne fichier", SYNC_STATUS_COLUMN, SOURCE_ID_COLUMN)
TRACKING_COLUMNS = frozenset({SYNC_STATUS_COLUMN, SOURCE_HASH_COLUMN, CURRENT_HASH_COLUMN})


def _source_id(value: object) -> str:
    text = "" if value is None else str(value).strip()
    prefix = "Pennylane : "
    return text[len(prefix):].strip() if text.startswith(prefix) else text


def _json_value(value: Any) -> Any:
    """Convertit les valeurs pandas en représentation stable pour le hash."""
    if value is None or value is pd.NA:
        return None
    try:
        if bool(pd.isna(value)):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, (pd.Timestamp, datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    if isinstance(value, dict):
        return {str(key): _json_value(item) for key, item in sorted(value.items(), key=lambda pair: str(pair[0]))}
    return value.item() if hasattr(value, "item") else value


def row_hash(row: pd.Series) -> str:
    """Calcule une empreinte stable des valeurs métier d'une ligne."""
    values = {
        str(column): _json_value(value)
        for column, value in row.items()
        if column not in TRACKING_COLUMNS
    }
    payload = json.dumps(values, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def prepare_pennylane_rows(imported: pd.DataFrame, *, source_row_start: int = 1) -> pd.DataFrame:
    """Prépare une copie éditable avec l'identifiant et le statut source."""
    if not isinstance(imported, pd.DataFrame):
        raise TypeError("imported doit être un DataFrame.")
    frame = imported.copy(deep=True).reset_index(drop=True)
    if "Source" not in frame.columns:
        frame["Source"] = ""
    if "Ligne fichier" not in frame.columns:
        frame["Ligne fichier"] = range(source_row_start, source_row_start + len(frame))
    frame[SYNC_STATUS_COLUMN] = "imported"
    frame[SOURCE_ID_COLUMN] = frame["Source"].map(_source_id)
    hashes = frame.apply(row_hash, axis=1)
    frame[SOURCE_HASH_COLUMN] = hashes
    frame[CURRENT_HASH_COLUMN] = hashes
    return frame


def merge_pennylane_rows(existing: pd.DataFrame, imported: pd.DataFrame, *, mode: str = "replace") -> pd.DataFrame:
    """Fusionne les lignes dans la grille sans modifier les DataFrames reçus."""
    if mode not in {"replace", "append"}:
        raise ValueError("mode doit être 'replace' ou 'append'.")
    old = existing.copy(deep=True).reset_index(drop=True)
    new = prepare_pennylane_rows(imported, source_row_start=len(old) + 1)
    if mode == "replace":
        return new
    columns = list(dict.fromkeys([*old.columns, *new.columns]))
    return pd.concat([old.reindex(columns=columns), new.reindex(columns=columns)], ignore_index=True)


def duplicate_rows(frame: pd.DataFrame, indices: Iterable[int]) -> pd.DataFrame:
    """Duplique les lignes sélectionnées et marque les copies comme nouvelles."""
    selected = [int(index) for index in indices if int(index) in frame.index]
    result = frame.copy(deep=True)
    if not selected:
        return result.reset_index(drop=True)
    copies = result.loc[selected].copy(deep=True)
    copies[SYNC_STATUS_COLUMN] = "new"
    copies[SOURCE_ID_COLUMN] = ""
    return pd.concat([result, copies], ignore_index=True)


def track_changes(frame: pd.DataFrame) -> pd.DataFrame:
    """Compare l'état courant avec l'état importé et met à jour les statuts.

    Les lignes `new` et `deleted_pending_review` gardent leur statut explicite.
    Les autres lignes deviennent `unchanged` ou `modified` selon leur hash.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("frame doit être un DataFrame.")
    result = frame.copy(deep=True).reset_index(drop=True)
    if SOURCE_HASH_COLUMN not in result.columns:
        result[SOURCE_HASH_COLUMN] = result.apply(row_hash, axis=1)
    current = result.apply(row_hash, axis=1)
    result[CURRENT_HASH_COLUMN] = current
    statuses = result.get(SYNC_STATUS_COLUMN, pd.Series("imported", index=result.index)).astype("string")
    result[SYNC_STATUS_COLUMN] = [
        status if status in {"new", "deleted", "deleted_pending_review", "sent", "conflict", "error"}
        else ("unchanged" if source == current_hash else "modified")
        for status, source, current_hash in zip(statuses, result[SOURCE_HASH_COLUMN], current)
    ]
    return result


def mark_deleted_rows(frame: pd.DataFrame, indices: Iterable[int]) -> pd.DataFrame:
    """Marque les lignes à supprimer sans effacer leur trace locale."""
    result = frame.copy(deep=True).reset_index(drop=True)
    selected = {int(index) for index in indices}
    if SYNC_STATUS_COLUMN not in result.columns:
        result[SYNC_STATUS_COLUMN] = "imported"
    result.loc[result.index.isin(selected), SYNC_STATUS_COLUMN] = "deleted_pending_review"
    return track_changes(result)


def delete_rows(frame: pd.DataFrame, indices: Iterable[int]) -> pd.DataFrame:
    """Supprime seulement de la grille locale, sans appel Pennylane."""
    selected = {int(index) for index in indices}
    return frame.loc[~frame.index.isin(selected)].copy(deep=True).reset_index(drop=True)


__all__ = [
    "CURRENT_HASH_COLUMN", "GRID_METADATA_COLUMNS", "SOURCE_HASH_COLUMN", "SOURCE_ID_COLUMN", "SYNC_STATUS_COLUMN",
    "delete_rows", "duplicate_rows", "mark_deleted_rows", "merge_pennylane_rows", "prepare_pennylane_rows", "row_hash", "track_changes",
]
