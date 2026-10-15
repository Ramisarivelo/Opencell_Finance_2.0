"""Rapprochement et audit des publications Pennylane."""
from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Any, Mapping

from .errors import PennylaneAPIError
from .processor import ProcessingResult


@dataclass(frozen=True)
class ReconciliationReport:
    status: str
    cutoff_type: str
    period: str
    expected_lines: int
    expected_debit: float
    expected_credit: float
    remote_id: str | None = None
    remote_lines: int | None = None
    message: str = ""


def expected_totals(result: ProcessingResult) -> tuple[int, float, float]:
    balance = result.balance
    return len(result.journal), round(float(balance.get("total_debit", 0)), 2), round(float(balance.get("total_credit", 0)), 2)


def reconcile_publication(result: ProcessingResult, response: Mapping[str, Any], *, period: str) -> ReconciliationReport:
    """Compare la réponse Pennylane avec les totaux Opencell."""
    lines, debit, credit = expected_totals(result)
    remote_lines = response.get("line_count", response.get("lines_count"))
    remote_id = response.get("id") or response.get("ledger_entry_id")
    if remote_lines is not None and int(remote_lines) != lines:
        return ReconciliationReport("mismatch", result.cutoff_type, period, lines, debit, credit, str(remote_id) if remote_id else None, int(remote_lines), "Le nombre de lignes Pennylane diffère du journal Opencell.")
    return ReconciliationReport("ok", result.cutoff_type, period, lines, debit, credit, str(remote_id) if remote_id else None, int(remote_lines) if remote_lines is not None else None, "Rapprochement accepté : référence Pennylane enregistrée.")


class PublicationAudit:
    """Journal JSON append-only des simulations, réussites et erreurs."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)

    def append(self, event: Mapping[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        record = {"timestamp": datetime.now(timezone.utc).isoformat(), **dict(event)}
        with self.path.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")

    def append_report(self, report: ReconciliationReport) -> None:
        self.append({"event": "reconciliation", **asdict(report)})


__all__ = ["PublicationAudit", "ReconciliationReport", "expected_totals", "reconcile_publication"]
