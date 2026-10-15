"""Recette comptable FAE reproductible et explicite sur les données disponibles."""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any, Mapping


@dataclass(frozen=True)
class FaeRecetteResult:
    reference_date: str
    status: str
    checks: tuple[dict[str, Any], ...]
    discrepancies: tuple[dict[str, Any], ...]
    limitations: tuple[str, ...]


def _number(value: Any) -> Decimal | None:
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value).replace(" ", "").replace(",", "."))
    except Exception:
        return None


def run_fae_recette(*, reference_date: date, actual: Mapping[str, Any] | None = None,
                    expected: Mapping[str, Any] | None = None) -> FaeRecetteResult:
    """Compare des métriques fournies et refuse une conclusion sans référence validée."""
    checks: list[dict[str, Any]] = []
    discrepancies: list[dict[str, Any]] = []
    actual = dict(actual or {})
    expected = dict(expected or {})
    metric_names = ("source_lines", "normalized_lines", "quarantine_lines", "publishable_lines",
                    "total_ht", "total_tva", "total_ttc", "journal_debit", "journal_credit")
    for metric in metric_names:
        if metric not in actual or metric not in expected:
            checks.append({"metric": metric, "status": "not_evaluated", "actual": actual.get(metric), "expected": expected.get(metric)})
            continue
        observed = _number(actual[metric])
        target = _number(expected[metric])
        ok = observed == target
        checks.append({"metric": metric, "status": "ok" if ok else "mismatch", "actual": str(observed), "expected": str(target)})
        if not ok:
            discrepancies.append({"metric": metric, "actual": str(observed), "expected": str(target), "cause": "à analyser avec la comptabilité"})
    complete = bool(expected) and all(item["status"] == "ok" for item in checks)
    status = "pass" if complete and not discrepancies else "pending_validation"
    limitations = (
        "Aucun snapshot Ledger Entry Lines non vide n'est disponible localement.",
        "Aucun résultat comptable validé n'a été fourni pour la clôture de référence.",
        "La recette ne peut donc pas confirmer les montants FAE réels ni la règle de non-facturation.",
    )
    return FaeRecetteResult(reference_date.isoformat(), status, tuple(checks), tuple(discrepancies), limitations)


def write_fae_recette(result: FaeRecetteResult, path: str | Path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(asdict(result), ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    return path


__all__ = ["FaeRecetteResult", "run_fae_recette", "write_fae_recette"]
