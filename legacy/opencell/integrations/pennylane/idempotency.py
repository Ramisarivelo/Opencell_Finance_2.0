"""Clés déterministes et garde contre les doubles écritures."""
from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from pathlib import Path

import pandas as pd


def journal_fingerprint(journal: pd.DataFrame) -> str:
    """Calcule une empreinte stable du contenu comptable, indépendante de l'index."""
    if not isinstance(journal, pd.DataFrame):
        raise TypeError("journal doit être un DataFrame.")
    columns = [column for column in journal.columns if column != "Ligne source"]
    records = journal.loc[:, columns].copy()
    if columns:
        records = records.fillna("").astype(str).sort_values(columns, kind="mergesort")
    payload = json.dumps(records.to_dict(orient="records"), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def idempotency_key(
    cutoff_type: str,
    period: str,
    journal: pd.DataFrame,
    *,
    company_id: str = "",
    pennylane_entry_id: str = "",
    pennylane_line_id: str = "",
) -> str:
    """Construit une clé distante ou une clé métier temporaire."""
    code = str(cutoff_type).upper().strip()
    if code not in {"PCA", "FAE", "AAE", "CCA", "FNP"}:
        raise ValueError(f"Type de cut-off inconnu : {cutoff_type!r}.")
    period = str(period).strip()
    if len(period) != 7 or period[4] != "-":
        raise ValueError("La période doit être au format YYYY-MM.")
    company = str(company_id).strip()
    entry = str(pennylane_entry_id).strip()
    line = str(pennylane_line_id).strip()
    if entry or line:
        if not company or not entry or not line:
            raise ValueError("company_id, pennylane_entry_id et pennylane_line_id sont requis pour une clé distante.")
        return f"OPENCELL|{company}|{code}|{period}|{entry}|{line}"
    return f"OPENCELL|{company or 'company-unknown'}|{code}|{period}|business|{journal_fingerprint(journal)}"


class IdempotencyRegistry:
    """Registre anti-doublon avec décision create/ignore/conflict."""

    def __init__(self, keys: Iterable[str] = (), *, path: str | Path | None = None) -> None:
        self.path = Path(path) if path else None
        self._records: dict[str, str] = {str(key): "" for key in keys}
        self._load()

    def _load(self) -> None:
        if self.path is None or not self.path.exists():
            return
        try:
            payload = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ValueError(f"Registre d'idempotence illisible : {self.path}") from exc
        if not isinstance(payload, dict):
            raise ValueError(f"Registre d'idempotence invalide : {self.path}")
        self._records.update({str(key): str(value) for key, value in payload.items()})

    def _save(self) -> None:
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(self.path.suffix + ".tmp")
        temporary.write_text(json.dumps(self._records, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")
        temporary.replace(self.path)

    def contains(self, key: str) -> bool:
        return str(key) in self._records

    def decision(self, key: str, fingerprint: str = "") -> str:
        """Retourne create, ignore ou conflict selon la clé et le contenu."""
        key = str(key)
        if key not in self._records:
            return "create"
        return "ignore" if self._records[key] == str(fingerprint) else "conflict"

    def reserve(self, key: str, fingerprint: str = "") -> bool:
        """Réserve une clé uniquement si elle n'a jamais été enregistrée."""
        key = str(key)
        if self.decision(key, fingerprint) != "create":
            return False
        self._records[key] = str(fingerprint)
        self._save()
        return True

    def record(self, key: str, fingerprint: str) -> str:
        """Enregistre une clé ou retourne la décision existante."""
        decision = self.decision(key, fingerprint)
        if decision == "create":
            self._records[str(key)] = str(fingerprint)
            self._save()
        return decision

    @staticmethod
    def update_allowed(*, pennylane_entry_id: str | None, pennylane_line_id: str | None) -> bool:
        """Une mise à jour distante exige les deux identifiants persistés."""
        return bool(str(pennylane_entry_id or "").strip() and str(pennylane_line_id or "").strip())


__all__ = ["IdempotencyRegistry", "idempotency_key", "journal_fingerprint"]
