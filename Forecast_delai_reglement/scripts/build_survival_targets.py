#!/usr/bin/env python
"""T3 — Cibles de survie : durée, censure, revues et exclusions motivées.

Références :
- Spécification, étape T3 « Cibles de survie » (livrables et critères) ;
- Spécification §3.1 (formules durée/événement), §6.1/6.2 (états et exclusions) ;
- BR-05, BR-06, BR-07, BR-08, BR-09, BR-03, TST-04.

Ce script :
- lit la copie tabulaire T1 (par défaut) en lecture seule ;
- reconstruit la table des factures historiques canoniques (T2) ;
- attache le statut de paiement normalisé au niveau facture ;
- construit les cibles durée/événement à la clôture paramétrée (YYYY-MM) ;
- produit un contrôle de sensibilité des règles de censure sur plusieurs
  clôtures ;
- valide les critères d'acceptation (aucun paiement post-clôture dans les
  labels, aucune cible Forecast, durées non négatives) ;
- écrit CSV + Markdown + JSON dans ``data/reports/eda/`` et les tables dans
  ``data/t3/``.

Aucune modélisation n'est exécutée. Aucune ligne source n'est supprimée.
Les contradictions ne sont jamais corrigées silencieusement (BR-06).
"""

from __future__ import annotations

import argparse
import json
import logging
import platform
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import pandas as pd

from opencell_payment import __version__ as package_version
from opencell_payment.config import ConfigError, T3Config
from opencell_payment.io import sha256_file
from opencell_payment.normalize import parse_dates
from opencell_payment.targets import (
    attach_invoice_payment_status,
    build_survival_targets,
    build_targets_from_historical,
    censoring_sensitivity,
    exclusion_breakdown,
    resolve_cutoff_date,
    survival_target_summary,
    validate_survival_targets,
)
from opencell_payment.grain import build_canonical_invoices

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.survival_targets_t3")

TARGET_SUMMARY_CSV = "t3_target_summary.csv"
TARGETS_CSV = "t3_survival_targets.csv"
EXCLUSION_CSV = "t3_exclusion_breakdown.csv"
SENSITIVITY_CSV = "t3_censoring_sensitivity.csv"
VALIDATION_CSV = "t3_validation_checks.csv"
REPORT_MD = "t3_survival_targets_report.md"
REPORT_JSON = "t3_survival_targets_report.json"
LOG_FILENAME = "t3_survival_targets_run.log"

DATE_COLUMNS_TO_PARSE = (
    "Invoice date",
    "Date paid",
    "Date payment expected",
    "Due date",
    "Period start date",
    "Period end date",
    "Accrual date",
    "Period",
)


def setup_logging(reports_dir: Path, level: str = "INFO") -> Path:
    reports_dir.mkdir(parents=True, exist_ok=True)
    log_path = reports_dir / LOG_FILENAME
    LOGGER.setLevel(getattr(logging, level.upper(), logging.INFO))
    LOGGER.handlers.clear()
    formatter = logging.Formatter("%(asctime)s | %(levelname)s | %(name)s | %(message)s")
    console = logging.StreamHandler(sys.stdout)
    console.setFormatter(formatter)
    file_handler = logging.FileHandler(log_path, mode="w", encoding="utf-8")
    file_handler.setFormatter(formatter)
    LOGGER.addHandler(console)
    LOGGER.addHandler(file_handler)
    return log_path


def _journal(journal: list[dict[str, Any]], step: str, started: float, **extra: Any) -> None:
    entry = {"step": step, "seconds": round(time.perf_counter() - started, 3)}
    entry.update(extra)
    journal.append(entry)
    LOGGER.info("Étape %s terminée en %.3f s | %s", step, entry["seconds"], extra)


def _to_csv(frame: pd.DataFrame, path: Path) -> dict[str, Any]:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(path, index=False, encoding="utf-8")
    return {"file": str(path), "rows": int(len(frame)), "bytes": path.stat().st_size}


def _md_table(frame: pd.DataFrame, max_rows: int = 40) -> str:
    if frame.empty:
        return "*(vide)*\n"
    view = frame.head(max_rows)
    header = "| " + " | ".join(str(c) for c in view.columns) + " |"
    sep = "|" + "|".join(["---"] * len(view.columns)) + "|"
    lines = [header, sep]
    for _, row in view.iterrows():
        cells = ["" if pd.isna(value) else str(value) for value in row.tolist()]
        lines.append("| " + " | ".join(cells) + " |")
    if len(frame) > max_rows:
        lines.append(f"| *… {len(frame) - max_rows} lignes supplémentaires dans le CSV* |  |")
    return "\n".join(lines) + "\n"


def load_input(config: T3Config, workbook: Path | None) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Charge le frame d'entrée (CSV T1 par défaut, sinon classeur source)."""
    info: dict[str, Any] = {}
    if workbook is not None:
        from opencell_payment.io import read_revenue_workbook

        frames = read_revenue_workbook(workbook, ["Revenue_database"])
        frame = frames["Revenue_database"]
        info["input_mode"] = "workbook"
        info["input_path"] = str(workbook)
        info["input_sha256"] = sha256_file(workbook)
    else:
        path = config.t1_csv_path
        if not path.exists():
            raise FileNotFoundError(
                f"Copie T1 introuvable: {path}. Exécuter d'abord "
                "scripts/audit_revenue_workbook.py ou passer --workbook."
            )
        frame = pd.read_csv(path, dtype="string", low_memory=False)
        info["input_mode"] = "t1_csv"
        info["input_path"] = str(path)
        info["input_sha256"] = sha256_file(path)
    info["n_rows"] = int(len(frame))
    info["n_columns"] = int(frame.shape[1])
    return frame, info


def normalize_dates(frame: pd.DataFrame) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    """Parse les colonnes de dates sur la copie de travail (frame d'entrée intact)."""
    reports: list[dict[str, Any]] = []
    out = frame.copy()
    for column in DATE_COLUMNS_TO_PARSE:
        if column not in out.columns:
            continue
        parsed, report = parse_dates(out[column], column=column)
        out[column] = parsed
        reports.append(report.to_row("input"))
    return out, reports


def run_t3(
    config: T3Config,
    workbook: Path | None = None,
    write_outputs: bool = True,
) -> dict[str, Any]:
    """Exécute T3 et retourne la structure du rapport JSON."""
    started = time.perf_counter()
    journal: list[dict[str, Any]] = []
    outputs: list[dict[str, Any]] = []

    if write_outputs:
        setup_logging(config.reports_dir, config.log_level)

    cutoff_date = resolve_cutoff_date(config.cutoff)
    LOGGER.info(
        "Début de T3 | entrée=%s | clôture=%s (%s)",
        workbook or config.t1_csv_path,
        config.cutoff,
        cutoff_date.date().isoformat(),
    )

    step = time.perf_counter()
    frame, input_info = load_input(config, workbook)
    _journal(journal, "chargement_entree", step, **{k: v for k, v in input_info.items()})

    step = time.perf_counter()
    frame, date_reports = normalize_dates(frame)
    _journal(journal, "normalisation_dates", step, n_columns=len(date_reports))

    # --- Cibles de survie (reconstruit la canonique T2 puis les cibles) ---
    step = time.perf_counter()
    targets = build_targets_from_historical(
        frame,
        config.cutoff,
        sources=config.historical_sources,
        transtype=config.historical_transtype,
    )
    _journal(journal, "cibles_survie", step, n_targets=int(len(targets)), cutoff=config.cutoff)

    # Recharge la canonique pour l'export (même pipeline).
    canonical = build_canonical_invoices(
        frame,
        sources=config.historical_sources,
        transtype=config.historical_transtype,
    )
    with_status = attach_invoice_payment_status(canonical, frame)

    summary = survival_target_summary(targets, config.cutoff)
    breakdown = exclusion_breakdown(targets)

    # --- Sensibilité censure ---
    step = time.perf_counter()
    sensitivity = censoring_sensitivity(
        frame,
        config.sensitivity_cutoffs,
        sources=config.historical_sources,
        transtype=config.historical_transtype,
    )
    _journal(journal, "sensibilite_censure", step, n_cutoffs=int(len(sensitivity)))

    # --- Validation ---
    step = time.perf_counter()
    violations = validate_survival_targets(targets, cutoff_date)
    validation = pd.DataFrame(
        [
            {"check": "acceptance_t3", "status": "FAIL" if violations else "PASS", "detail": v}
            for v in (violations or ["toutes les contrôles passent"])
        ]
    )
    _journal(journal, "validation", step, n_violations=len(violations))
    if violations:
        for violation in violations:
            LOGGER.error("Violation T3: %s", violation)

    step = time.perf_counter()
    sha_check = input_info.get("input_sha256")
    if workbook is not None and sha_check:
        unchanged = sha256_file(workbook) == sha_check
    else:
        unchanged = True
    _journal(journal, "integrite_entree", step, unchanged=unchanged)
    if workbook is not None and not unchanged:
        raise RuntimeError("Le fichier d'entrée a changé pendant le traitement T3 !")

    tables = {
        "targets": targets,
        "summary": summary,
        "breakdown": breakdown,
        "sensitivity": sensitivity,
        "validation": validation,
        "canonical_with_status": with_status,
        "date_reports": pd.DataFrame(date_reports),
    }

    if write_outputs:
        config.reports_dir.mkdir(parents=True, exist_ok=True)
        config.t3_dir.mkdir(parents=True, exist_ok=True)
        step = time.perf_counter()
        outputs.append(_to_csv(summary, config.reports_dir / TARGET_SUMMARY_CSV))
        outputs.append(_to_csv(targets, config.reports_dir / TARGETS_CSV))
        outputs.append(_to_csv(breakdown, config.reports_dir / EXCLUSION_CSV))
        outputs.append(_to_csv(sensitivity, config.reports_dir / SENSITIVITY_CSV))
        outputs.append(_to_csv(validation, config.reports_dir / VALIDATION_CSV))
        outputs.append(_to_csv(targets, config.t3_dir / "survival_targets.csv"))
        outputs.append(_to_csv(with_status, config.t3_dir / "canonical_with_status.csv"))
        _journal(journal, "ecriture_csv", step, n_files=len(outputs))

    report: dict[str, Any] = {
        "run_id": uuid.uuid4().hex[:12],
        "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "input": input_info,
        "input_unchanged": unchanged,
        "environment": {
            "python": platform.python_version(),
            "pandas": pd.__version__,
            "platform": platform.platform(),
        },
        "cutoff": config.cutoff,
        "cutoff_date": cutoff_date.date().isoformat(),
        "sensitivity_cutoffs": list(config.sensitivity_cutoffs),
        "target_summary": summary.to_dict(orient="records"),
        "exclusion_breakdown": breakdown.to_dict(orient="records"),
        "censoring_sensitivity": sensitivity.to_dict(orient="records"),
        "validation_violations": violations,
        "n_target_rows": int(len(targets)),
        "modeling_performed": False,
        "data_ready": False,
        "open_questions": [
            "OPEN_DECISION (OD-08): comment identifier avec certitude un avoir appliqué "
            "à une facture (lettrage) ?",
            "OPEN_DECISION (OD-09): les paiements historiques représentent-ils le "
            "règlement intégral ?",
            "OPEN_DECISION (OD-05): quel Deal status autorise la prédiction ?",
        ],
        "limitations": [
            "La clôture est un paramètre YYYY-MM explicite ; changer de clôture "
            "reconstruit toutes les cibles (aucun historique figé n'est réutilisé).",
            "Les contradictions (Paid sans date, date < facture, statut inconnu) sont "
            "REVIEW/EXCLUDED_LABEL, jamais corrigées par hypothèse (BR-06).",
            "Aucune ligne Forecast n'entre dans les cibles (BR-03).",
            "Aucun plafond de durée n'est appliqué (BR-07).",
            "Aucune modélisation n'est exécutée en T3 ; les données ne sont PAS "
            "déclarées prêtes.",
        ],
        "commands": [
            "python -m pip install -r requirements.txt",
            "python scripts/build_survival_targets.py --cutoff " + config.cutoff,
            "python -m pytest -q",
        ],
        "journal": journal,
        "outputs": outputs,
        "seconds_total": round(time.perf_counter() - started, 3),
    }

    if write_outputs:
        md_path = config.reports_dir / REPORT_MD
        json_path = config.reports_dir / REPORT_JSON
        md_path.write_text(_render_markdown(report, tables), encoding="utf-8")
        json_path.write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
        LOGGER.info("Rapports: %s | %s", md_path, json_path)

    LOGGER.info(
        "T3 terminé en %.3f s | cibles=%d | violations=%d | rapports dans %s",
        report["seconds_total"],
        len(targets),
        len(violations),
        config.reports_dir,
    )
    return report


def _render_markdown(report: dict[str, Any], tables: dict[str, pd.DataFrame]) -> str:
    lines: list[str] = []
    lines.append("# T3 — Rapport cibles de survie\n")
    lines.append(f"- **Run** : `{report['run_id']}`")
    lines.append(f"- **Généré le** : {report['generated_at_utc']} (UTC)")
    lines.append(f"- **Script** : `scripts/build_survival_targets.py` v{report['script_version']} (package v{report['package_version']})")
    lines.append(f"- **Entrée** : `{report['input']['input_path']}` ({report['input']['input_mode']})")
    lines.append(f"- **SHA-256 entrée** : `{report['input']['input_sha256']}`")
    lines.append(f"- **Entrée inchangée après traitement** : **{report['input_unchanged']}**")
    lines.append(f"- **Clôture** : `{report['cutoff']}` -> **{report['cutoff_date']}**")
    lines.append(f"- **Python** {report['environment']['python']} · pandas {report['environment']['pandas']}")
    lines.append(f"- **Durée totale** : {report['seconds_total']} s")
    lines.append(f"- **Modélisation exécutée** : **{report['modeling_performed']}**")
    lines.append(f"- **Données déclarées prêtes** : **{report['data_ready']}**")
    lines.append(f"- **Violations d'acceptation** : **{len(report['validation_violations'])}**\n")
    lines.append("Commandes de reproduction :\n")
    lines.append("```bash")
    for command in report["commands"]:
        lines.append(command)
    lines.append("```\n")

    lines.append("## 1. Synthèse des cibles\n")
    lines.append("Formules (Spécification §3.1) : payé au plus tard à la clôture -> `event=1`, durée = Date paid − Invoice date ; ouvert ou payé après -> censure `event=0`, suivi = clôture − Invoice date.\n")
    lines.append(_md_table(tables["summary"], max_rows=80))

    lines.append("## 2. Exclusions et revues par motif\n")
    lines.append("Chaque facture non labellisée reçoit un état et un motif explicites (BR-05/06, §6.2).\n")
    lines.append(_md_table(tables["breakdown"], max_rows=50))

    lines.append("## 3. Sensibilité des règles de censure\n")
    lines.append("Recalcul des cibles sur plusieurs clôtures pour démontrer le comportement de la censure (critère T3).\n")
    lines.append(_md_table(tables["sensitivity"], max_rows=20))

    lines.append("## 4. Validation (critères d'acceptation)\n")
    lines.append(_md_table(tables["validation"], max_rows=20))

    lines.append("## 5. Limites et questions ouvertes\n")
    for limitation in report["limitations"]:
        lines.append(f"- {limitation}")
    lines.append("")
    for question in report["open_questions"]:
        lines.append(f"- {question}")
    lines.append("")
    lines.append("> **Rappel** : aucune modélisation n'est exécutée en T3. Les données restent non déclarées prêtes tant que les questions ouvertes ne sont pas tranchées.")
    lines.append("")
    return "\n".join(lines)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="T3 — Cibles de survie (durée, censure, exclusions)")
    parser.add_argument(
        "--workbook",
        type=Path,
        default=None,
        help="Relecture du classeur source (sinon copie T1 CSV).",
    )
    parser.add_argument(
        "--input-csv",
        type=Path,
        default=None,
        help="Chemin vers la copie T1 CSV (défaut: config T3).",
    )
    parser.add_argument(
        "--cutoff",
        type=str,
        default=None,
        help="Clôture YYYY-MM (défaut: config T3, dernier jour du mois).",
    )
    parser.add_argument(
        "--outdir",
        type=Path,
        default=None,
        help="Répertoire des rapports (défaut: config T3).",
    )
    parser.add_argument(
        "--t3-dir",
        type=Path,
        default=None,
        help="Répertoire des tables T3 (défaut: config T3).",
    )
    parser.add_argument(
        "--log-level",
        type=str,
        default=None,
        choices=["DEBUG", "INFO", "WARNING", "ERROR"],
        help="Niveau de journalisation.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    overrides: dict[str, Any] = {}
    if args.input_csv is not None:
        overrides["t1_csv_path"] = args.input_csv
    if args.cutoff is not None:
        overrides["cutoff"] = args.cutoff
    if args.outdir is not None:
        overrides["reports_dir"] = args.outdir
    if args.t3_dir is not None:
        overrides["t3_dir"] = args.t3_dir
    if args.log_level is not None:
        overrides["log_level"] = args.log_level
    try:
        config = T3Config(**overrides)
    except ConfigError as exc:
        print(f"Erreur de configuration: {exc}", file=sys.stderr)
        return 2

    report = run_t3(config, workbook=args.workbook, write_outputs=True)
    violations = report["validation_violations"]
    print("\n--- RÉSUMÉ T3 ---")
    print(f"Cibles construites : {report['n_target_rows']}")
    print(f"Clôture : {report['cutoff']} -> {report['cutoff_date']}")
    print(f"Violations d'acceptation : {len(violations)}")
    for violation in violations:
        print(f"  ! {violation}")
    print(f"Fichiers générés : {len(report['outputs']) + 2}")
    for output in report["outputs"]:
        print(f"  - {output['file']}")
    print(f"  - {config.reports_dir / REPORT_MD}")
    print(f"  - {config.reports_dir / REPORT_JSON}")
    print("Aucune modélisation exécutée. Les données ne sont PAS déclarées prêtes.")
    return 1 if violations else 0


if __name__ == "__main__":
    raise SystemExit(main())
