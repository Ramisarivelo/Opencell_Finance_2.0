"""Mise à jour contrôlée des lignes Pennylane existantes."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Mapping

import pandas as pd

from opencell.ui.pennylane_grid import SOURCE_HASH_COLUMN, SOURCE_ID_COLUMN, SYNC_STATUS_COLUMN, track_changes

from .client import PennylaneClient
from .errors import PennylaneConfigurationError, PennylanePermissionError


class PennylaneUpdater:
    """Relit, compare puis met à jour une ligne sans écraser un conflit distant."""

    def __init__(self, client: PennylaneClient) -> None:
        self.client = client

    @staticmethod
    def _payload(response: Any) -> Mapping[str, Any]:
        if isinstance(response, Mapping) and isinstance(response.get("data"), Mapping):
            return response["data"]
        return response if isinstance(response, Mapping) else {}

    @staticmethod
    def _remote_hash(payload: Mapping[str, Any]) -> str:
        for field in (SOURCE_HASH_COLUMN, "current_row_hash", "row_hash"):
            value = str(payload.get(field) or "").strip()
            if value:
                return value
        return ""

    @staticmethod
    def _with_status(frame: pd.DataFrame, index: int, status: str, *, error: str = "") -> pd.DataFrame:
        result = frame.copy(deep=True)
        if SYNC_STATUS_COLUMN not in result.columns:
            result[SYNC_STATUS_COLUMN] = ""
        result.loc[index, SYNC_STATUS_COLUMN] = status
        if error:
            result.loc[index, "last_error"] = error
        return result

    def update_modified(
        self,
        frame: pd.DataFrame,
        *,
        row_index: int,
        changed_fields: Mapping[str, Any],
        approved: bool,
        remote_path: str | None = None,
        sync_report: Any = None,
        source_id: str = "",
    ) -> dict[str, Any]:
        """Met à jour une ligne ``modified`` après relecture distante.

        ``changed_fields`` contient uniquement les champs métier modifiés ; ils
        sont envoyés tels quels dans le PATCH. Toute divergence d'empreinte ou
        absence d'empreinte distante devient un conflit bloquant.
        """
        if not approved:
            raise PennylanePermissionError("La mise à jour Pennylane nécessite une confirmation explicite.")
        if not isinstance(frame, pd.DataFrame) or row_index not in frame.index:
            raise PennylaneConfigurationError("Ligne locale introuvable.")
        if SYNC_STATUS_COLUMN not in frame.columns or str(frame.loc[row_index, SYNC_STATUS_COLUMN]).strip() != "modified":
            raise PennylaneConfigurationError("La mise à jour accepte uniquement une ligne au statut modified.")
        entry_id = str(frame.loc[row_index, SOURCE_ID_COLUMN] if SOURCE_ID_COLUMN in frame.columns else "").strip()
        line_id = str(frame.loc[row_index, "pennylane_line_id"] if "pennylane_line_id" in frame.columns else "").strip()
        if not entry_id or not line_id:
            raise PennylaneConfigurationError("pennylane_entry_id et pennylane_line_id sont obligatoires pour une mise à jour.")
        source_hash = str(frame.loc[row_index, SOURCE_HASH_COLUMN] if SOURCE_HASH_COLUMN in frame.columns else "").strip()
        if not source_hash:
            raise PennylaneConfigurationError("source_row_hash absent : mise à jour bloquée.")
        path = remote_path or f"/ledger_entries/{entry_id}/lines/{line_id}"
        remote_response = self.client.get(path)
        remote = self._payload(remote_response)
        remote_hash = self._remote_hash(remote)
        if not remote_hash:
            updated = self._with_status(frame, row_index, "conflict", error="Empreinte distante absente.")
            outcome = {"mode": "conflict", "reason": "REMOTE_HASH_MISSING", "remote": remote_response, "updated_frame": updated}
            if sync_report is not None:
                sync_report.record(outcome, source_id=source_id)
            return outcome
        if remote_hash != source_hash:
            updated = self._with_status(frame, row_index, "conflict", error="La ligne distante a changé depuis l'import.")
            outcome = {"mode": "conflict", "reason": "REMOTE_CHANGED", "remote": remote_response, "updated_frame": updated}
            if sync_report is not None:
                sync_report.record(outcome, source_id=source_id)
            return outcome
        fields = {str(key): value for key, value in dict(changed_fields).items() if str(key) not in {SOURCE_HASH_COLUMN, "current_row_hash", SYNC_STATUS_COLUMN}}
        if not fields:
            outcome = {"mode": "unchanged", "remote": remote_response, "updated_frame": frame.copy(deep=True)}
            if sync_report is not None:
                sync_report.record(outcome, source_id=source_id)
            return outcome
        self.client.settings.validate(for_write=True)
        response = self.client.patch(path, json=fields)
        updated = self._with_status(frame, row_index, "sent")
        updated.loc[row_index, SOURCE_HASH_COLUMN] = updated.loc[row_index, "current_row_hash"] if "current_row_hash" in updated.columns else source_hash
        updated.loc[row_index, "last_synced_at"] = datetime.now(timezone.utc).isoformat()
        updated.loc[row_index, "last_error"] = ""
        outcome = {"mode": "updated", "response": response, "remote": remote_response, "updated_frame": track_changes(updated)}
        if sync_report is not None:
            sync_report.record(outcome, source_id=source_id)
        return outcome


__all__ = ["PennylaneUpdater"]
