"""Suppression logique avec audit obligatoire, sans suppression comptable distante.

La politique retenue délègue l'extourne au logiciel comptable. Une suppression
locale n'est donc jamais une preuve d'annulation dans Pennylane.
"""
from __future__ import annotations

from copy import deepcopy
from uuid import uuid4

import pandas as pd

from .cutoff_config import CutoffPennylaneConfig
from .errors import PennylaneConfigurationError, PennylanePermissionError
from .reconciliation import PublicationAudit


STATUS = "Statut synchronisation"


def _text(value: object) -> str:
    return "" if value is None or pd.isna(value) else str(value).strip()


class CancellationService:
    """Conserve la ligne et journalise chaque transition avant de la retourner."""

    def __init__(self, config: CutoffPennylaneConfig, audit: PublicationAudit):
        self.config = config
        self.audit = audit

    def _row(self, frame: pd.DataFrame, index: object) -> pd.Series:
        if not frame.index.is_unique or index not in frame.index:
            raise PennylaneConfigurationError("La ligne doit avoir un index unique et existant.")
        return frame.loc[index]

    def _save(self, frame, index, updates, event, actor, reason):
        if not _text(actor) or not _text(reason):
            raise PennylaneConfigurationError("Auteur et motif obligatoires.")
        before = deepcopy(self._row(frame, index).to_dict())
        result = frame.copy(deep=True)
        for key, value in updates.items():
            if key not in result:
                result[key] = pd.Series(index=result.index, dtype=object)
            result.at[index, key] = value
        # Une panne d'archivage interrompt la transition : la source reste intacte.
        self.audit.append({"event": event, "company_id": self.config.company_id,
                           "module": self.config.module, "period": self.config.closing_period_iso,
                           "actor": actor, "reason": reason, "before": before,
                           "after": deepcopy(result.loc[index].to_dict())})
        return result

    def request(self, frame, index, *, actor: str, reason: str):
        row = self._row(frame, index)
        if _text(row.get(STATUS)) == "deleted":
            return frame.copy(deep=True)  # Un second clic n'ouvre pas une autre demande.
        entry = _text(row.get("pennylane_entry_id"))
        if not entry:
            raise PennylaneConfigurationError("Identifiant Pennylane absent : annulation distante impossible.")
        if self.config.extourne_mode != "accounting_software":
            raise PennylanePermissionError("Politique non activée : l'extourne est gérée par le logiciel comptable.")
        return self._save(frame, index, {
            STATUS: "deleted", "cancellation_id": uuid4().hex,
            "cancellation_state": "pending_approval",
            "cancellation_action": "review_in_accounting_software",
        }, "cancellation_requested", actor, reason)

    def approve(self, frame, index, *, approved: bool, actor: str, reason: str):
        if not approved:
            raise PennylanePermissionError("Validation explicite requise avant toute annulation comptable.")
        row = self._row(frame, index)
        if _text(row.get(STATUS)) != "deleted" or _text(row.get("cancellation_state")) != "pending_approval":
            raise PennylaneConfigurationError("Aucune demande de suppression en attente de validation.")
        return self._save(frame, index, {"cancellation_state": "awaiting_accounting_software"},
                          "cancellation_approved", actor, reason)

    def record_external_result(self, frame, index, *, confirmed: bool, reference: str,
                               actor: str, reason: str):
        """Archive une confirmation humaine, sans prétendre l'avoir vérifiée par API."""
        row = self._row(frame, index)
        if not confirmed or not _text(reference):
            raise PennylanePermissionError("Confirmation et référence comptable obligatoires.")
        if _text(row.get("cancellation_state")) != "awaiting_accounting_software":
            raise PennylaneConfigurationError("La demande doit être validée avant d'enregistrer son résultat.")
        return self._save(frame, index, {
            "cancellation_state": "externally_confirmed", "cancellation_reference": reference,
        }, "cancellation_externally_confirmed", actor, reason)


__all__ = ["CancellationService"]
