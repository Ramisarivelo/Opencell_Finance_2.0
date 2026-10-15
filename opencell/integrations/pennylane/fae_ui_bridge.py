"""Données de présentation FAE pour l'interface et les exports d'audit."""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any, Mapping


def build_fae_audit_view(*, closing_date: date, source: str, filters: Mapping[str, Any],
                         normalized_rows: list[Mapping[str, Any]], quarantine_rows: list[Mapping[str, Any]],
                         publishable_rows: list[Mapping[str, Any]], journal_rows: list[Mapping[str, Any]],
                         totals: Mapping[str, Any], export_allowed: bool) -> dict[str, Any]:
    """Construit un modèle d'affichage sans aucun calcul métier inline."""
    return {
        "module": "FAE", "closing_date": closing_date.isoformat(), "source": source,
        "filters": dict(filters), "counts": {
            "source": len(normalized_rows), "quarantine": len(quarantine_rows),
            "publishable": len(publishable_rows), "journal_rows": len(journal_rows),
        }, "totals": dict(totals), "export_allowed": bool(export_allowed),
        "quarantine_rows": [dict(row) for row in quarantine_rows],
        "publishable_rows": [dict(row) for row in publishable_rows],
        "journal_rows": [dict(row) for row in journal_rows],
    }


def export_fae_audit_json(view: Mapping[str, Any], path: str | Path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(dict(view), ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    return path


__all__ = ["build_fae_audit_view", "export_fae_audit_json"]
