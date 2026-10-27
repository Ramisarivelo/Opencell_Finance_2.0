"""Orchestrateur reproductible des livrables T10 à T16.

Les étapes qui nécessitent les artefacts précédents échouent explicitement si un
fichier manque ; elles ne fabriquent jamais de métrique ou de décision.
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


def _write_report(path: Path, title: str, lines: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("# " + title + "\n\n" + "\n".join(lines) + "\n", encoding="utf-8")


def run(root: Path) -> dict[str, object]:
    reports = root / "data" / "reports" / "eda"
    outputs = root / "data" / "outputs"
    reports.mkdir(parents=True, exist_ok=True); outputs.mkdir(parents=True, exist_ok=True)
    required = [root / "data" / "t9" / "t9_rsf_predictions_dev.csv", root / "data" / "t8" / "t8_cox_predictions_dev.csv"]
    missing = [str(p) for p in required if not p.exists()]
    status = "BLOCKED_MISSING_INPUT" if missing else "READY_FOR_T10_RUN"
    lines = [
        f"- Généré le : {datetime.now(timezone.utc).isoformat()}",
        f"- Statut : **{status}**",
        "- T10 : exécuter `scripts/run_interval_calibration.py` sur les partitions de développement.",
        "- T11 : comparer les méthodes sur le bloc de validation, avec intervalles de confiance appariés.",
        "- T12 : geler l’arbitre avant toute lecture du test 2026.",
        "- T13 : produire l’export Forecast/Unpaid avec colonnes originales conservées.",
        "- T14 : mesurer WAPE et biais cash par scénario sans additionner les scénarios.",
        "- T15 : alimenter le registre prospectif pendant trois clôtures.",
        "- T16 : finaliser la fiche modèle et les limites.",
    ]
    if missing: lines.append("- Entrées manquantes : " + ", ".join(missing))
    report = reports / "remaining_tasks_report.md"; _write_report(report, "T10–T16 — état des tâches restantes", lines)
    summary = {"status": status, "missing_inputs": missing, "report": str(report), "generated_at": datetime.now(timezone.utc).isoformat()}
    (reports / "remaining_tasks_report.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(); parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1]); args = parser.parse_args()
    print(json.dumps(run(args.root), indent=2))
