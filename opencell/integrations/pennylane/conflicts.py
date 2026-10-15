"""Détection et résolution explicite des conflits de synchronisation."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

import pandas as pd

from opencell.ui.pennylane_grid import (
    CURRENT_HASH_COLUMN,
    SOURCE_HASH_COLUMN,
    SOURCE_ID_COLUMN,
    SYNC_STATUS_COLUMN,
    row_hash,
)


CONFLICT_ACTIONS = frozenset({"reload_remote", "keep_local", "discard_local"})


@dataclass(frozen=True)
class ConflictRecord:
    """Les trois versions nécessaires à une décision humaine."""

    row_index: int
    source_hash: str
    local_hash: str
    remote_hash: str
    imported_values: Mapping[str, Any]
    remote_values: Mapping[str, Any]
    local_values: Mapping[str, Any]
    status: str = "conflict"
    reason: str = "REMOTE_CHANGED"


def make_conflict(
    frame: pd.DataFrame,
    *,
    row_index: int,
    imported_values: Mapping[str, Any] | None = None,
    remote_values: Mapping[str, Any],
    remote_hash: str,
    reason: str = "REMOTE_CHANGED",
) -> ConflictRecord:
    """Construit un conflit sans modifier la grille."""
    if not isinstance(frame, pd.DataFrame) or row_index not in frame.index:
        raise ValueError("Ligne locale introuvable.")
    row = frame.loc[row_index]
    local = {str(key): value for key, value in row.to_dict().items()}
    imported = dict(imported_values or local)
    return ConflictRecord(
        row_index=row_index,
        source_hash=str(row.get(SOURCE_HASH_COLUMN, "") or ""),
        local_hash=str(row.get(CURRENT_HASH_COLUMN, "") or ""),
        remote_hash=str(remote_hash or ""),
        imported_values=imported,
        remote_values=dict(remote_values),
        local_values=local,
        reason=reason,
    )


def _apply_values(frame: pd.DataFrame, row_index: int, values: Mapping[str, Any], status: str) -> pd.DataFrame:
    result = frame.copy(deep=True)
    for key, value in values.items():
        if key in {SOURCE_HASH_COLUMN, CURRENT_HASH_COLUMN, SYNC_STATUS_COLUMN}:
            continue
        if key not in result.columns:
            result[key] = pd.NA
        result.loc[row_index, key] = value
    result.loc[row_index, SYNC_STATUS_COLUMN] = status
    calculated = row_hash(result.loc[row_index])
    result.loc[row_index, SOURCE_HASH_COLUMN] = calculated
    result.loc[row_index, CURRENT_HASH_COLUMN] = calculated
    return result


def resolve_conflict(frame: pd.DataFrame, conflict: ConflictRecord, action: str) -> dict[str, Any]:
    """Applique uniquement l'action explicitement choisie par l'utilisateur.

    ``keep_local`` conserve la modification et demande une nouvelle validation.
    Les deux autres choix remplacent la ligne locale par une version connue.
    Aucun appel réseau n'est effectué.
    """
    if action not in CONFLICT_ACTIONS:
        raise ValueError(f"Action de conflit inconnue : {action!r}.")
    if conflict.row_index not in frame.index:
        raise ValueError("Ligne du conflit absente de la grille.")
    if action == "reload_remote":
        updated = _apply_values(frame, conflict.row_index, conflict.remote_values, "unchanged")
        return {"action": action, "status": "unchanged", "requires_revalidation": False, "updated_frame": updated}
    if action == "discard_local":
        updated = _apply_values(frame, conflict.row_index, conflict.imported_values, "unchanged")
        return {"action": action, "status": "unchanged", "requires_revalidation": False, "updated_frame": updated}
    updated = frame.copy(deep=True)
    updated.loc[conflict.row_index, SYNC_STATUS_COLUMN] = "modified"
    updated.loc[conflict.row_index, "last_error"] = "Conflit conservé : nouvelle validation requise."
    return {"action": action, "status": "modified", "requires_revalidation": True, "updated_frame": updated}


__all__ = ["CONFLICT_ACTIONS", "ConflictRecord", "make_conflict", "resolve_conflict"]
