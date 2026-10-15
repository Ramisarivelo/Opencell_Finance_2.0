"""Rapport lisible des opérations de synchronisation Pennylane."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Mapping

from .errors import PennylaneAPIError, http_user_message


def _solution(status: int | None) -> str:
    return {
        400: "Vérifier le payload, les comptes, le journal et la période.",
        401: "Renouveler le token et vérifier PENNYLANE_COMPANY_ID.",
        403: "Demander le scope d'écriture et l'accès à la société cible.",
        404: "Vérifier l'identifiant et l'endpoint de la ressource.",
        409: "Relire la ressource et traiter le conflit avant de réessayer.",
        429: "Attendre puis réessayer après la limite de débit.",
    }.get(status, "Consulter le message technique et vérifier la configuration.")


@dataclass(frozen=True)
class SyncError:
    module: str
    period: str
    source_id: str
    endpoint: str
    http_status: int | None
    code: str
    message: str
    solution: str


@dataclass
class SyncReport:
    """Compteurs affichables et erreurs contextualisées d'une synchronisation."""

    company_id: str
    module: str
    period: str
    created: int = 0
    updated: int = 0
    unchanged: int = 0
    duplicates: int = 0
    conflicts: int = 0
    errors: int = 0
    error_details: list[SyncError] = field(default_factory=list)
    started_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    finished_at: str | None = None

    def record(self, result: Mapping[str, Any], *, source_id: str = "") -> None:
        mode = str(result.get("mode", "")).lower()
        if mode in {"published", "created", "sent"}:
            self.created += 1
        elif mode in {"updated", "update"}:
            self.updated += 1
        elif mode in {"unchanged", "ignored"}:
            self.unchanged += 1
        elif mode in {"duplicate", "duplicates"}:
            self.duplicates += 1
        elif mode in {"conflict", "conflicts"}:
            self.conflicts += 1
        elif mode in {"error", "failed"}:
            self.errors += 1
        else:
            raise ValueError(f"Résultat de synchronisation inconnu : {mode!r}.")

    def add_error(self, error: Exception, *, source_id: str = "", endpoint: str = "") -> SyncError:
        if isinstance(error, PennylaneAPIError):
            status = error.status_code
            message = error.user_message
            endpoint = endpoint or error.endpoint or ""
            code = f"HTTP_{status}" if status is not None else "NETWORK_ERROR"
        else:
            status = None
            message = str(error)
            code = error.__class__.__name__.upper()
        detail = SyncError(self.module, self.period, str(source_id), endpoint, status,
                           code, message, _solution(status))
        self.error_details.append(detail)
        self.errors += 1
        return detail

    def finish(self) -> None:
        self.finished_at = datetime.now(timezone.utc).isoformat()

    @property
    def total_operations(self) -> int:
        return self.created + self.updated + self.unchanged + self.duplicates + self.conflicts + self.errors

    def counters(self) -> dict[str, int]:
        return {"Créées": self.created, "Mises à jour": self.updated,
                "Inchangées": self.unchanged, "Doublons ignorés": self.duplicates,
                "Conflits": self.conflicts, "Erreurs": self.errors}

    def to_dict(self) -> dict[str, Any]:
        payload = asdict(self)
        payload["counters"] = self.counters()
        payload["total_operations"] = self.total_operations
        return payload


__all__ = ["SyncError", "SyncReport"]
