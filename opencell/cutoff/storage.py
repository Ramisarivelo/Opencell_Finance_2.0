"""Persistance locale des brouillons FAE, sans sauvegarder le journal calculé."""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
import json
import math
import os
from pathlib import Path
import re
import tempfile
from typing import Any

import pandas as pd


class DraftError(ValueError):
    """Brouillon absent, invalide ou impossible à écrire."""


_MONTH = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _key(action: str, annee_mois: str) -> tuple[str, str]:
    action = str(action or "").strip().upper()
    month = str(annee_mois or "").strip()
    if not re.fullmatch(r"[A-Z0-9_-]+", action):
        raise DraftError("Action de brouillon invalide.")
    if not _MONTH.fullmatch(month):
        raise DraftError("Le mois doit respecter le format AAAA-MM.")
    return action, month


def draft_path(action: str, annee_mois: str, chemin_base: str | Path) -> Path:
    action, month = _key(action, annee_mois)
    return Path(chemin_base) / action / f"{month}.json"


def _encode(value: Any) -> Any:
    if value is None:
        return None
    try:
        missing = pd.isna(value)
        if isinstance(missing, bool) and missing:
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, Decimal):
        return {"__type__": "decimal", "value": str(value)}
    if isinstance(value, pd.Timestamp):
        return {"__type__": "datetime", "value": value.isoformat()}
    if isinstance(value, datetime):
        return {"__type__": "datetime", "value": value.isoformat()}
    if isinstance(value, date):
        return {"__type__": "date", "value": value.isoformat()}
    if isinstance(value, (str, int, bool, float)):
        if isinstance(value, float) and not math.isfinite(value):
            return None
        return value
    return str(value)


def _decode(value: Any) -> Any:
    if isinstance(value, dict) and value.get("__type__") == "decimal":
        return Decimal(value["value"])
    if isinstance(value, dict) and value.get("__type__") == "date":
        return date.fromisoformat(value["value"])
    if isinstance(value, dict) and value.get("__type__") == "datetime":
        parsed = pd.to_datetime(value["value"], errors="raise")
        return parsed.to_pydatetime()
    return value


def save_draft(action: str, annee_mois: str, frame: pd.DataFrame, custom_columns: list[str] | tuple[str, ...],
               chemin_base: str | Path, *, custom_column_types: dict[str, str] | None = None,
               overwrite: bool = False) -> Path:
    """Sauvegarde atomiquement un brouillon identifié par action et mois."""
    if not isinstance(frame, pd.DataFrame):
        raise DraftError("Le brouillon doit être un DataFrame.")
    target = draft_path(action, annee_mois, chemin_base)
    if target.exists() and not overwrite:
        raise DraftError("Un brouillon existe déjà ; confirmez son remplacement.")
    payload = {
        "action": _key(action, annee_mois)[0], "annee_mois": annee_mois,
        "saved_at": datetime.now().astimezone().isoformat(),
        "columns": list(frame.columns),
        "custom_columns": list(custom_columns),
        "custom_column_types": dict(custom_column_types or {}),
        "rows": [[_encode(value) for value in row] for row in frame.itertuples(index=False, name=None)],
    }
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary_name = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=target.parent, delete=False,
                                        prefix=f".{target.stem}-", suffix=".tmp") as stream:
            temporary_name = stream.name
            json.dump(payload, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary_name, target)
    except OSError as exc:
        if temporary_name:
            Path(temporary_name).unlink(missing_ok=True)
        raise DraftError(f"Impossible d'enregistrer le brouillon : {exc}") from exc
    return target


def load_draft(action: str, annee_mois: str, chemin_base: str | Path) -> dict[str, Any] | None:
    """Charge un brouillon ; un JSON corrompu devient une erreur explicite."""
    target = draft_path(action, annee_mois, chemin_base)
    if not target.exists():
        return None
    try:
        payload = json.loads(target.read_text(encoding="utf-8"))
        columns = payload["columns"]
        rows = payload.get("rows", [])
        if not isinstance(columns, list) or not all(isinstance(column, str) for column in columns):
            raise DraftError("Colonnes de brouillon invalides.")
        frame = pd.DataFrame([[_decode(value) for value in row] for row in rows], columns=columns)
        if any(len(row) != len(columns) for row in rows):
            raise DraftError("Nombre de valeurs incohérent dans le brouillon.")
        return {"rows": frame, "custom_columns": list(payload.get("custom_columns", [])),
                "custom_column_types": dict(payload.get("custom_column_types", {})),
                "saved_at": payload.get("saved_at"), "action": payload.get("action"),
                "annee_mois": payload.get("annee_mois"), "path": target}
    except DraftError:
        raise
    except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        raise DraftError(f"Brouillon corrompu ou illisible : {target.name}.") from exc
