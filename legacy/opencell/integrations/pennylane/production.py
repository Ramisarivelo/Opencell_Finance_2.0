"""Porte de production : aucune bascule implicite depuis le mode test."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Mapping

from .errors import PennylanePermissionError


@dataclass(frozen=True)
class ProductionChecklist:
    api_contract_verified: bool = False
    sandbox_test_passed: bool = False
    accounting_approved: bool = False
    idempotency_persisted: bool = False
    rollback_documented: bool = False
    monitoring_ready: bool = False

    @property
    def ready(self) -> bool:
        return all((self.api_contract_verified, self.sandbox_test_passed,
                    self.accounting_approved, self.idempotency_persisted,
                    self.rollback_documented, self.monitoring_ready))


def assert_production_ready(checklist: ProductionChecklist, settings: Mapping[str, str]) -> None:
    """Refuse la production tant que chaque preuve n'est pas fournie."""
    if not checklist.ready:
        missing = [field for field, value in checklist.__dict__.items() if not value]
        raise PennylanePermissionError("Passage en production refusé. Preuves manquantes : " + ", ".join(missing))
    if str(settings.get("PENNYLANE_ENV", "")).lower() != "production":
        raise PennylanePermissionError("PENNYLANE_ENV=production est requis pour la production.")
    if str(settings.get("PENNYLANE_PRODUCTION_APPROVED", "")).lower() not in {"1", "true", "oui"}:
        raise PennylanePermissionError("PENNYLANE_PRODUCTION_APPROVED doit être confirmé explicitement.")


__all__ = ["ProductionChecklist", "assert_production_ready"]
