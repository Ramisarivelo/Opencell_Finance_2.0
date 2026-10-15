"""Archivage local des preuves d'extraction et de synchronisation."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
from typing import Any, Mapping, Sequence

import pandas as pd


class ArchiveSecurityError(ValueError):
    """Donnée sensible ou chemin dangereux détecté avant archivage."""


_SENSITIVE = re.compile(r"(?:token|secret|authorization|password|client[_-]?secret|api[_-]?key)", re.I)
_SAFE_VALUE = re.compile(r"^[A-Za-z0-9._-]+$")


@dataclass(frozen=True)
class ArchiveResult:
    directory: Path
    manifest: Mapping[str, Any]


def _safe_part(value: object, label: str) -> str:
    text = str(value or "").strip()
    if not text or text in {".", ".."} or not _SAFE_VALUE.fullmatch(text):
        raise ArchiveSecurityError(f"{label} contient un caractère ou un chemin interdit.")
    return text


def _safe_data(value: Any, path: str = "payload") -> Any:
    if isinstance(value, Mapping):
        result = {}
        for key, item in value.items():
            key_text = str(key)
            if _SENSITIVE.search(key_text):
                raise ArchiveSecurityError(f"Donnée sensible détectée dans {path}.{key_text}.")
            result[key_text] = _safe_data(item, f"{path}.{key_text}")
        return result
    if isinstance(value, (list, tuple)):
        return [_safe_data(item, f"{path}[]") for item in value]
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class PennylaneArchiver:
    """Écrit un dossier complet et manifesté pour une société/période/module."""

    FILES = (
        "extraction_raw.json", "extraction_normalized.parquet", "grid_before_edit.parquet",
        "grid_after_edit.parquet", "journal_generated.xlsx", "sync_result.json",
        "idempotency_registry.json", "audit_log.jsonl",
    )

    def __init__(self, root: str | Path, *, code_version: str = "unknown", user: str = "", session_id: str = ""):
        self.root = Path(root)
        self.code_version = str(code_version or "unknown")
        self.user = str(user or "")
        self.session_id = str(session_id or "")

    def _target(self, company_id: str, closing_period: str, module: str) -> Path:
        # Le sous-dossier module évite qu'une période partagée par plusieurs
        # cut-offs ne remplace silencieusement l'archive d'un autre module.
        return self.root / _safe_part(company_id, "company_id") / _safe_part(closing_period, "closing_period") / _safe_part(module.upper(), "module")

    @staticmethod
    def _atomic_bytes(path: Path, content: bytes) -> None:
        temporary = path.with_name(path.name + ".tmp")
        temporary.write_bytes(content)
        temporary.replace(path)

    def _json(self, path: Path, payload: Any) -> None:
        content = json.dumps(_safe_data(payload), ensure_ascii=False, indent=2, default=str).encode("utf-8")
        self._atomic_bytes(path, content)

    def _parquet(self, path: Path, frame: pd.DataFrame | None) -> None:
        temporary = path.with_name(path.name + ".tmp")
        (frame.copy(deep=True) if isinstance(frame, pd.DataFrame) else pd.DataFrame()).to_parquet(temporary, index=False)
        temporary.replace(path)

    def _excel(self, path: Path, frame: pd.DataFrame | None) -> None:
        temporary = path.with_name(path.name + ".tmp.xlsx")
        (frame.copy(deep=True) if isinstance(frame, pd.DataFrame) else pd.DataFrame()).to_excel(temporary, index=False)
        temporary.replace(path)

    def archive(
        self,
        *,
        company_id: str,
        closing_period: str,
        module: str,
        extraction_raw: Mapping[str, Any] | None = None,
        extraction_normalized: pd.DataFrame | None = None,
        grid_before_edit: pd.DataFrame | None = None,
        grid_after_edit: pd.DataFrame | None = None,
        journal_generated: pd.DataFrame | None = None,
        sync_result: Mapping[str, Any] | None = None,
        idempotency_registry: Mapping[str, Any] | None = None,
        audit_events: Sequence[Mapping[str, Any]] = (),
    ) -> ArchiveResult:
        directory = self._target(company_id, closing_period, module)
        directory.mkdir(parents=True, exist_ok=True)
        safe_events = [_safe_data(event) for event in audit_events]
        self._json(directory / "extraction_raw.json", extraction_raw or {})
        self._parquet(directory / "extraction_normalized.parquet", extraction_normalized)
        self._parquet(directory / "grid_before_edit.parquet", grid_before_edit)
        self._parquet(directory / "grid_after_edit.parquet", grid_after_edit)
        self._excel(directory / "journal_generated.xlsx", journal_generated)
        self._json(directory / "sync_result.json", sync_result or {})
        self._json(directory / "idempotency_registry.json", idempotency_registry or {})
        audit_path = directory / "audit_log.jsonl"
        lines = []
        common = {"company_id": str(company_id), "closing_period": str(closing_period),
                  "module": str(module).upper(), "code_version": self.code_version,
                  "user": self.user, "session_id": self.session_id}
        for event in safe_events:
            lines.append(json.dumps({**common, "timestamp": datetime.now(timezone.utc).isoformat(), **event}, ensure_ascii=False, default=str))
        previous = audit_path.read_bytes() if audit_path.exists() else b""
        addition = ("\n".join(lines) + ("\n" if lines else "")).encode("utf-8")
        self._atomic_bytes(audit_path, previous + addition)
        archived_at = datetime.now(timezone.utc).isoformat()
        manifest = {"company_id": str(company_id), "closing_period": str(closing_period),
                    "module": str(module).upper(), "archived_at": archived_at,
                    "code_version": self.code_version, "user": self.user,
                    "session_id": self.session_id, "files": {}}
        for name in self.FILES:
            target = directory / name
            manifest["files"][name] = {"sha256": _sha256(target), "bytes": target.stat().st_size,
                                       "archived_at": archived_at, "company_id": str(company_id),
                                       "closing_period": str(closing_period), "module": str(module).upper(),
                                       "code_version": self.code_version, "user": self.user,
                                       "session_id": self.session_id}
        self._json(directory / "archive_manifest.json", manifest)
        return ArchiveResult(directory, manifest)


__all__ = ["ArchiveResult", "ArchiveSecurityError", "PennylaneArchiver"]
