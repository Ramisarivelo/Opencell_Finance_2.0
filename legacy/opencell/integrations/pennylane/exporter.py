"""Simulation et export contrôlé des journaux vers Pennylane."""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Mapping

import pandas as pd

from .client import PennylaneClient
from .errors import PennylaneConfigurationError, PennylanePermissionError
from .idempotency import IdempotencyRegistry, idempotency_key, journal_fingerprint
from .processor import ProcessingResult


def _number(value: Any) -> float:
    if value in (None, ""):
        return 0.0
    return float(Decimal(str(value).replace(",", ".")))


class PennylaneExporter:
    """Produit un payload contrôlable et publie uniquement en sandbox autorisé."""

    def __init__(self, client: PennylaneClient, *, registry: IdempotencyRegistry | None = None) -> None:
        self.client = client
        self.registry = registry or IdempotencyRegistry()

    def build_payload(self, result: ProcessingResult, *, journal_id: str,
                      account_ids: Mapping[str, str], period: str,
                      piece_label: str | None = None) -> tuple[str, dict[str, Any]]:
        if not result.export_allowed:
            raise PennylaneConfigurationError("Le journal Opencell n'est pas exportable.")
        if not journal_id:
            raise PennylaneConfigurationError("journal_id est obligatoire.")
        if not account_ids:
            raise PennylaneConfigurationError("La correspondance des comptes Pennylane est obligatoire.")
        journal = result.journal
        lines: list[dict[str, Any]] = []
        for index, row in journal.iterrows():
            account = str(row.get("Numéro de compte", row.get("N° compte", row.get("Compte", "")))).strip()
            if not account:
                raise PennylaneConfigurationError(f"Compte absent à la ligne comptable {index + 1}.")
            account_id = account_ids.get(account)
            if not account_id:
                raise PennylaneConfigurationError(f"Compte Pennylane non mappé : {account}.")
            lines.append({
                "ledger_account_id": account_id,
                "debit": round(_number(row.get("Débit")), 2),
                "credit": round(_number(row.get("Crédit")), 2),
                "label": str(row.get("Libellé de ligne", "")),
            })
        posting_date = period + "-01"
        if result.cutoff_type == "FAE":
            from .fae_closing import closing_month_end
            from opencell.cutoff.journal import check_balance
            posting_date = closing_month_end(period).isoformat()
            dates = pd.to_datetime(journal.get("Date"), errors="coerce")
            if journal.empty or dates is None or dates.isna().any() or not dates.dt.strftime("%Y-%m-%d").eq(posting_date).all():
                raise PennylaneConfigurationError("Toutes les dates FAE doivent correspondre à la fin du mois cible.")
            if not check_balance(journal)["equilibre"]:
                raise PennylaneConfigurationError("Le journal FAE est déséquilibré.")
        key = idempotency_key(result.cutoff_type, period, journal, company_id=str(self.client.settings.company_id or ""))
        payload = {
            "journal_id": journal_id,
            "date": posting_date,
            "label": piece_label or f"Opencell {result.cutoff_type} {period}",
            "external_id": key,
            "lines": lines,
        }
        return key, payload

    @staticmethod
    def _response_id(response: Any) -> str:
        if isinstance(response, Mapping):
            candidate = response.get("id") or response.get("ledger_entry_id")
            if not candidate and isinstance(response.get("data"), Mapping):
                candidate = response["data"].get("id") or response["data"].get("ledger_entry_id")
            return str(candidate or "").strip()
        return ""

    def publish_new(self, result: ProcessingResult, source_frame: pd.DataFrame, *, approved: bool,
                    sync_report: Any = None, source_id: str = "", **kwargs: Any) -> dict[str, Any]:
        """Charge une écriture issue exclusivement de lignes nouvelles validées.

        Cette méthode ne modifie jamais ``source_frame``. Elle retourne une
        copie avec le statut ``sent`` et l'identifiant reçu afin que l'UI puisse
        l'enregistrer dans ``st.session_state``.
        """
        if not approved:
            raise PennylanePermissionError("La création Pennylane nécessite une confirmation explicite.")
        if not isinstance(source_frame, pd.DataFrame) or source_frame.empty:
            raise PennylaneConfigurationError("Aucune ligne nouvelle à charger.")
        status_column = "Statut synchronisation"
        if status_column not in source_frame.columns:
            raise PennylaneConfigurationError("La colonne Statut synchronisation est obligatoire.")
        statuses = source_frame[status_column].fillna("").astype(str).str.strip()
        if not bool((statuses == "new").all()):
            raise PennylaneConfigurationError("Le bouton Charger à Pennylane accepte uniquement les lignes au statut new.")
        key, payload = self.build_payload(result, **kwargs)
        fingerprint = journal_fingerprint(result.journal)
        decision = self.registry.decision(key, fingerprint)
        if decision == "ignore":
            outcome = {"mode": "duplicate", "idempotency_key": key, "response": None,
                       "updated_frame": source_frame.copy(deep=True)}
            if sync_report is not None:
                sync_report.record(outcome, source_id=source_id)
            return outcome
        if decision == "conflict":
            raise PennylanePermissionError("Une écriture de même clé existe avec un contenu différent : conflit à traiter.")
        self.client.settings.validate(for_write=True)
        response = self.client.post("/ledger_entries", json=payload)
        remote_id = self._response_id(response)
        if not remote_id:
            raise PennylaneConfigurationError("Réponse Pennylane sans identifiant d'écriture : publication à rapprocher manuellement.")
        self.registry.record(key, fingerprint)
        updated = source_frame.copy(deep=True)
        updated[status_column] = "sent"
        if "pennylane_entry_id" in updated.columns:
            updated["pennylane_entry_id"] = remote_id
        outcome = {"mode": "published", "idempotency_key": key, "response": response,
                   "remote_id": remote_id, "updated_frame": updated}
        if sync_report is not None:
            sync_report.record(outcome, source_id=source_id)
        return outcome

    def simulate(self, result: ProcessingResult, **kwargs: Any) -> dict[str, Any]:
        """Retourne le JSON qui serait envoyé, sans appel réseau."""
        key, payload = self.build_payload(result, **kwargs)
        return {"mode": "dry_run", "idempotency_key": key, "payload": payload}

    def publish(self, result: ProcessingResult, *, approved: bool, **kwargs: Any) -> dict[str, Any]:
        """Publie une écriture après confirmation explicite et garde-fous."""
        if not approved:
            raise PennylanePermissionError("La publication Pennylane nécessite une confirmation explicite.")
        key, payload = self.build_payload(result, **kwargs)
        self.client.settings.validate(for_write=True)
        if self.registry.contains(key):
            raise PennylanePermissionError(f"Écriture déjà réservée : {key}.")
        response = self.client.post("/ledger_entries", json=payload)
        self.registry.reserve(key)
        return {"mode": "published", "idempotency_key": key, "response": response}


__all__ = ["PennylaneExporter"]
