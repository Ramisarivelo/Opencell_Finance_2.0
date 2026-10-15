"""Génération locale des écritures de cut-off et de leur aperçu.

Cette étape applique les règles Opencell via ``process_cutoff``. Elle ne fait
aucun POST Pennylane et ne réserve aucune clé d'idempotence.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any, Mapping

import pandas as pd

from .processor import ProcessingResult, process_cutoff


@dataclass(frozen=True)
class AccountingGenerationResult:
    """Résultat complet affichable dans l'aperçu avant publication."""

    processing: ProcessingResult
    journal: pd.DataFrame
    metadata: Mapping[str, Any]
    audit_event: Mapping[str, Any]

    @property
    def export_allowed(self) -> bool:
        return self.processing.export_allowed


def _source_map(frame: pd.DataFrame) -> dict[int, dict[str, str]]:
    result: dict[int, dict[str, str]] = {}
    for position, (_, row) in enumerate(frame.iterrows(), start=1):
        raw_source = row.get("Source", "")
        raw_identifier = row.get("pennylane_entry_id", "")
        source = "" if raw_source is None or pd.isna(raw_source) else str(raw_source).strip()
        identifier = "" if raw_identifier is None or pd.isna(raw_identifier) else str(raw_identifier).strip()
        if not identifier and source.startswith("Pennylane : "):
            identifier = source.removeprefix("Pennylane : ").strip()
        result[position] = {"Source": source, "pennylane_entry_id": identifier}
    return result


def _attach_traceability(journal: pd.DataFrame, frame: pd.DataFrame) -> pd.DataFrame:
    """Ajoute la source Pennylane sans modifier le journal d'origine."""
    result = journal.copy(deep=True)
    source_map = _source_map(frame)
    trace = []
    for _, row in result.iterrows():
        raw_line = row.get("Ligne source")
        try:
            line = int(raw_line)
        except (TypeError, ValueError):
            line = 0
        trace.append(source_map.get(line, {"Source": "", "pennylane_entry_id": ""}))
    if trace:
        trace_frame = pd.DataFrame(trace, index=result.index)
        for column in ("Source", "pennylane_entry_id"):
            result[column] = trace_frame[column]
    else:
        result["Source"] = pd.Series(dtype="object")
        result["pennylane_entry_id"] = pd.Series(dtype="object")
    return result


def generate_accounting_entry(
    cutoff_type: str,
    frame: pd.DataFrame,
    closing_date: date,
    *,
    vat_referential: Mapping[str, Decimal] | None = None,
    extourne_mode: str = "automatic",
) -> AccountingGenerationResult:
    """Valide, applique les règles et génère un aperçu comptable local.

    ``extourne_mode`` est une information de traçabilité uniquement à cette
    étape. La création de l'extourne relève d'une tâche ultérieure.
    """
    mode = str(extourne_mode).strip().lower()
    if mode not in {"automatic", "software", "pennylane", "opencell"}:
        raise ValueError("extourne_mode doit être automatic, software, pennylane ou opencell.")
    processing = process_cutoff(cutoff_type, frame, closing_date, vat_referential=vat_referential)
    journal = _attach_traceability(processing.journal, frame)
    problems = list(getattr(processing.validation, "problems", []))
    errors = sum(1 for problem in problems if problem.get("severity") in {"bloquant", "error"})
    warnings = sum(1 for problem in problems if problem.get("severity") in {"avertissement", "warning"})
    balance = dict(processing.balance)
    metadata = {
        "module": processing.cutoff_type,
        "closing_date": closing_date.isoformat(),
        "extourne_mode": mode,
        "source_line_count": int(len(frame)),
        "generated_line_count": int(len(journal)),
        "valid_line_count": int(len(journal)) if processing.export_allowed else int(journal.attrs.get("retained_line_count", len(journal))),
        "invalid_line_count": errors,
        "warning_count": warnings,
        "total_debit": balance.get("total_debit", Decimal("0.00")),
        "total_credit": balance.get("total_credit", Decimal("0.00")),
        "difference": balance.get("ecart", Decimal("0.00")),
        "equilibre": bool(balance.get("equilibre", False)),
        "export_allowed": bool(processing.export_allowed),
    }
    audit_event = {
        "event": "accounting_generation",
        "module": processing.cutoff_type,
        "period": closing_date.isoformat(),
        "extourne_mode": mode,
        "source_line_count": metadata["source_line_count"],
        "generated_line_count": metadata["generated_line_count"],
        "total_debit": str(metadata["total_debit"]),
        "total_credit": str(metadata["total_credit"]),
        "difference": str(metadata["difference"]),
        "export_allowed": metadata["export_allowed"],
    }
    return AccountingGenerationResult(processing, journal, metadata, audit_event)


__all__ = ["AccountingGenerationResult", "generate_accounting_entry"]
