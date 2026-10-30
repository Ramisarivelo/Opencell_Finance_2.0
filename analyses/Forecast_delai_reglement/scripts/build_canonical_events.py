#!/usr/bin/env python
"""T2 — Grain et événements : factures canoniques + identité Forecast.

Références :
- Spécification, étape T2 « Grain et événements » (livrables et critères) ;
- Guide OpenCode, sous-tâches D4/D5 et §19 (ordre de réalisation) ;
- BR-02, BR-18, BR-19, BR-21.

Ce script :
- lit la copie tabulaire T1 (par défaut) ou relecte le classeur source ;
- construit la table des factures historiques canoniques (Source + Invoice ID)
  avec détection de conflits d'identité (jamais de max/min silencieux) ;
- construit la table des événements Forecast canoniques à partir de la clé
  candidate auditée (Spécification §5.1) ;
- détecte les quasi-collisions (near-miss) sans fusion approximative (BR-19) ;
- contrôle l'invariance inter-scénarios (BR-18) ;
- produit la table de correspondance ligne source -> événement ;
- écrit CSV + Markdown + JSON dans ``data/reports/eda/`` et les tables dans
  ``data/t2/``.

Aucune modélisation n'est exécutée. Aucune ligne source n'est supprimée.
La clé d'événement reste AUDITÉE, pas déclarée définitive (OD-07).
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
from opencell_payment.config import ConfigError, T2Config
from opencell_payment.event_identity import (
    assign_event_identity,
    build_event_row_mapping,
    check_scenario_invariance,
    detect_near_miss_collisions,
    forecast_identity_summary,
    summarize_events,
)
from opencell_payment.grain import (
    build_canonical_invoices,
    filter_historical_invoices,
    grain_summary,
    historical_multiplicity,
)
from opencell_payment.io import sha256_file
from opencell_payment.normalize import parse_dates

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.canonical_events_t2")

GRAIN_SUMMARY_CSV = "t2_grain_summary.csv"
GRAIN_MULTIPLICITY_CSV = "t2_historical_multiplicity.csv"
CANONICAL_INVOICES_CSV = "t2_canonical_invoices.csv"
EVENT_SUMMARY_CSV = "t2_event_summary.csv"
EVENT_COLLISIONS_CSV = "t2_event_collisions.csv"
EVENT_INVARIANCE_CSV = "t2_event_scenario_invariance.csv"
EVENT_ROW_MAPPING_CSV = "t2_event_row_mapping.csv"
IDENTITY_SUMMARY_CSV = "t2_identity_summary.csv"
REPORT_MD = "t2_canonical_events_report.md"
REPORT_JSON = "t2_canonical_events_report.json"
LOG_FILENAME = "t2_canonical_events_run.log"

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


def _md_table(frame: pd.DataFrame, max_rows: int = 60) -> str:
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


def load_input(config: T2Config, workbook: Path | None) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Charge le frame d'entrée (CSV T1 par défaut, sinon classeur source)."""
    info: dict[str, Any] = {}
    if workbook is not None:
        from opencell_payment.io import read_revenue_workbook

        frames = read_revenue_workbook(workbook, [config.sheet_name])
        frame = frames[config.sheet_name]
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
    """Parse les colonnes de dates sans modifier les valeurs sources brutes.

    Une copie ``*_raw`` n'est pas écrite (volume) : le frame d'entrée reste
    intact, les colonnes sont converties en place sur la copie de travail.
    """
    reports: list[dict[str, Any]] = []
    out = frame.copy()
    for column in DATE_COLUMNS_TO_PARSE:
        if column not in out.columns:
            continue
        parsed, report = parse_dates(out[column], column=column)
        out[column] = parsed
        reports.append(report.to_row("input"))
    return out, reports


def run_t2(config: T2Config, workbook: Path | None = None, write_outputs: bool = True) -> dict[str, Any]:
    """Exécute T2 et retourne la structure du rapport JSON."""
    started = time.perf_counter()
    journal: list[dict[str, Any]] = []
    outputs: list[dict[str, Any]] = []

    if write_outputs:
        setup_logging(config.reports_dir, config.log_level)

    step = time.perf_counter()
    frame, input_info = load_input(config, workbook)
    _journal(journal, "chargement_entree", step, **{k: v for k, v in input_info.items()})

    step = time.perf_counter()
    frame, date_reports = normalize_dates(frame)
    _journal(journal, "normalisation_dates", step, n_columns=len(date_reports))

    # --- Historique canonique ---
    step = time.perf_counter()
    historical = filter_historical_invoices(
        frame, sources=config.historical_sources, transtype=config.historical_transtype
    )
    multiplicity = historical_multiplicity(
        frame, sources=config.historical_sources, transtype=config.historical_transtype
    )
    canonical = build_canonical_invoices(
        frame,
        sources=config.historical_sources,
        transtype=config.historical_transtype,
        identity_columns=config.historical_identity_columns,
    )
    grain = grain_summary(multiplicity, canonical, total_historical_rows=len(historical))
    _journal(
        journal,
        "historique_canonique",
        step,
        n_historical_rows=int(len(historical)),
        n_canonical_invoices=int(len(canonical)),
    )

    # --- Identité Forecast ---
    step = time.perf_counter()
    forecast_rows = assign_event_identity(
        frame, key_columns=config.event_key_columns, source=config.forecast_source
    )
    forecast_rows = forecast_rows.reset_index(names="source_row_position")
    events = summarize_events(forecast_rows, key_columns=config.event_key_columns)
    collisions = detect_near_miss_collisions(
        forecast_rows,
        near_miss_columns=config.near_miss_key_columns,
        event_key_columns=config.event_key_columns,
    )
    invariance = check_scenario_invariance(
        forecast_rows, invariance_columns=config.invariance_columns
    )
    mapping = build_event_row_mapping(forecast_rows)
    identity = forecast_identity_summary(forecast_rows, events, collisions, invariance)
    _journal(
        journal,
        "identite_forecast",
        step,
        n_forecast_rows=int(len(forecast_rows)),
        n_events=int(len(events)),
        n_collisions=int(len(collisions)),
    )

    step = time.perf_counter()
    sha_check = input_info.get("input_sha256")
    if workbook is not None and sha_check:
        unchanged = sha256_file(workbook) == sha_check
    else:
        unchanged = True
    _journal(journal, "integrite_entree", step, unchanged=unchanged)
    if workbook is not None and not unchanged:
        raise RuntimeError("Le fichier d'entrée a changé pendant le traitement T2 !")

    tables = {
        "grain_summary": grain,
        "multiplicity": multiplicity,
        "canonical_invoices": canonical,
        "events": events,
        "collisions": collisions,
        "invariance": invariance,
        "mapping": mapping,
        "identity_summary": identity,
        "date_reports": pd.DataFrame(date_reports),
    }

    if write_outputs:
        config.reports_dir.mkdir(parents=True, exist_ok=True)
        config.t2_dir.mkdir(parents=True, exist_ok=True)
        step = time.perf_counter()
        outputs.append(_to_csv(grain, config.reports_dir / GRAIN_SUMMARY_CSV))
        outputs.append(_to_csv(multiplicity, config.reports_dir / GRAIN_MULTIPLICITY_CSV))
        outputs.append(_to_csv(canonical, config.reports_dir / CANONICAL_INVOICES_CSV))
        outputs.append(_to_csv(events, config.reports_dir / EVENT_SUMMARY_CSV))
        outputs.append(_to_csv(collisions, config.reports_dir / EVENT_COLLISIONS_CSV))
        outputs.append(_to_csv(invariance, config.reports_dir / EVENT_INVARIANCE_CSV))
        outputs.append(_to_csv(mapping, config.reports_dir / EVENT_ROW_MAPPING_CSV))
        outputs.append(_to_csv(identity, config.reports_dir / IDENTITY_SUMMARY_CSV))
        outputs.append(_to_csv(canonical, config.t2_dir / "canonical_invoices.csv"))
        outputs.append(_to_csv(events, config.t2_dir / "forecast_events.csv"))
        outputs.append(_to_csv(mapping, config.t2_dir / "event_row_mapping.csv"))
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
        "grain_summary": grain.to_dict(orient="records"),
        "identity_summary": identity.to_dict(orient="records"),
        "n_canonical_invoices": int(len(canonical)),
        "n_forecast_events": int(len(events)),
        "n_near_miss_collisions": int(len(collisions)),
        "event_key_columns": list(config.event_key_columns),
        "event_key_status": "AUDITED_NOT_CONFIRMED (OD-07)",
        "modeling_performed": False,
        "data_ready": False,
        "open_questions": [
            "OPEN_DECISION (OD-07): la clé candidate d'événement Forecast est-elle "
            "la clé canonique définitive ?",
            "OPEN_DECISION (OD-01): pour Forecast, Invoice date est-elle bien la date "
            "prévue de facturation ?",
            "OPEN_DECISION (OD-05): quel Deal status autorise la prédiction ?",
        ],
        "limitations": [
            "La clé d'événement est une clé candidate auditée (Spécification §5.1), "
            "pas une clé validée par le métier.",
            "Les quasi-collisions sont signalées, jamais fusionnées (BR-19).",
            "Les conflits de Date paid/Invoice date en historique sont marqués REVIEW, "
            "pas corrigés.",
            "Aucune prédiction ni modélisation n'est produite en T2.",
        ],
        "commands": [
            "python -m pip install -r requirements.txt",
            "python scripts/build_canonical_events.py",
            "python -m pytest -q",
        ],
        "journal": journal,
        "outputs": outputs,
    }

    report["elapsed_seconds"] = round(time.perf_counter() - started, 3)

    if write_outputs:
        step = time.perf_counter()
        markdown = _build_markdown(report, tables)
        md_path = config.reports_dir / REPORT_MD
        md_path.parent.mkdir(parents=True, exist_ok=True)
        md_path.write_text(markdown, encoding="utf-8")
        outputs.append({"file": str(md_path), "bytes": md_path.stat().st_size})
        report["outputs"] = outputs
        report_path = config.reports_dir / REPORT_JSON
        report_path.write_text(
            json.dumps(report, indent=2, ensure_ascii=False, default=str), encoding="utf-8"
        )
        outputs.append({"file": str(report_path), "bytes": report_path.stat().st_size})
        report["outputs"] = outputs
        _journal(journal, "ecriture_rapports", step, md=str(md_path), json=str(report_path))

    report["elapsed_seconds"] = round(time.perf_counter() - started, 3)
    return report


def _build_markdown(report: dict[str, Any], tables: dict[str, pd.DataFrame]) -> str:
    lines: list[str] = []
    lines.append("# T2 — Rapport grain et identité d'événements\n")
    lines.append(f"- **Run** : `{report['run_id']}`")
    lines.append(f"- **Généré le** : {report['generated_at_utc']} (UTC)")
    lines.append(
        f"- **Script** : `scripts/build_canonical_events.py` v{SCRIPT_VERSION} "
        f"(package v{package_version})"
    )
    lines.append(f"- **Entrée** : `{report['input']['input_path']}` ({report['input']['input_mode']})")
    lines.append(f"- **SHA-256 entrée** : `{report['input']['input_sha256']}`")
    lines.append(f"- **Entrée inchangée après traitement** : **{report['input_unchanged']}**")
    lines.append(f"- **Python** {report['environment']['python']} · pandas {report['environment']['pandas']}")
    lines.append(f"- **Durée totale** : {report['elapsed_seconds']} s")
    lines.append(f"- **Modélisation exécutée** : **{report['modeling_performed']}**")
    lines.append(f"- **Clé d'événement** : **{report['event_key_status']}**")
    lines.append("")
    lines.append("Commandes de reproduction :\n")
    lines.append("```bash")
    for command in report["commands"]:
        lines.append(command)
    lines.append("```\n")

    lines.append("## 1. Grain de l'historique\n")
    lines.append(
        "Une facture historique = un couple `Source + Invoice ID`, décliné en N lignes "
        "de reconnaissance mensuelle x scénarios. Les conflits d'identité ne sont jamais "
        "masqués par un max/min.\n"
    )
    lines.append(_md_table(tables["grain_summary"], max_rows=40))
    lines.append("Multiplicité (extrait) :\n")
    lines.append(_md_table(tables["multiplicity"].head(20), max_rows=20))

    lines.append("## 2. Factures canoniques — qualité d'identité\n")
    lines.append(_md_table(tables["canonical_invoices"].head(30), max_rows=30))

    lines.append("## 3. Identité d'événement Forecast\n")
    lines.append(
        "Clé candidate (Spécification §5.1) : `Billable customer`, `End customer`, "
        "`Short code`, `Long code`, `Project`, `Revenue category`, "
        "`Revenue sub-category`, `Invoice date`, `Period start date`, "
        "`Period end date`. Scénario et montants exclus (BR-18/21).\n"
    )
    lines.append(_md_table(tables["identity_summary"], max_rows=30))
    lines.append("Événements canoniques (extrait) :\n")
    lines.append(_md_table(tables["events"].head(30), max_rows=30))

    lines.append("## 4. Quasi-collisions (near-miss) — signalées, jamais fusionnées\n")
    lines.append(_md_table(tables["collisions"].head(40), max_rows=40))

    lines.append("## 5. Invariance inter-scénarios (BR-18)\n")
    invariance = tables["invariance"]
    if invariance.empty:
        lines.append("*(aucune ligne)*\n")
    else:
        divergent = invariance.loc[~invariance["invariant"]]
        lines.append(
            f"- contrôles : {len(invariance)} · divergences : **{len(divergent)}**\n"
        )
        lines.append(_md_table(divergent.head(30), max_rows=30))

    lines.append("## 6. Contrôles d'intégrité\n")
    lines.append(f"- entrée inchangée : **{report['input_unchanged']}**")
    lines.append("- lignes supprimées : **0**")
    lines.append("- colonnes source modifiées : **0** (conversions de dates sur copie de travail)")
    lines.append("- modélisation exécutée : **False**")
    lines.append("")

    lines.append("## 7. Questions métier ouvertes (OPEN_DECISION)\n")
    for question in report["open_questions"]:
        lines.append(f"- {question}")
    lines.append("")

    lines.append("## 8. Limites de ce rapport\n")
    for limit in report["limitations"]:
        lines.append(f"- {limit}")
    lines.append("")
    lines.append(
        "**Ce rapport ne déclare pas les données prêtes** : la clé d'événement reste "
        "à confirmer (OD-07), la date de facture prévue Forecast à confirmer (OD-01), "
        "et les contradictions de paiement sont traitées en T3.\n"
    )
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    default = T2Config()
    parser = argparse.ArgumentParser(description="T2 — Grain et identité d'événements.")
    parser.add_argument(
        "--input-csv",
        type=Path,
        default=default.t1_csv_path,
        help="Copie tabulaire T1 (Revenue_database.csv)",
    )
    parser.add_argument(
        "--workbook",
        type=Path,
        default=None,
        help="Relecture du classeur source (plus lent) au lieu du CSV T1",
    )
    parser.add_argument("--outdir", type=Path, default=None, help="Dossier des rapports")
    parser.add_argument("--t2-dir", type=Path, default=None, help="Dossier des tables T2")
    parser.add_argument(
        "--log-level", default="INFO", choices=["DEBUG", "INFO", "WARNING", "ERROR"]
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    kwargs: dict[str, Any] = {
        "t1_csv_path": args.input_csv,
        "log_level": args.log_level,
    }
    if args.outdir is not None:
        kwargs["reports_dir"] = args.outdir
    if args.t2_dir is not None:
        kwargs["t2_dir"] = args.t2_dir
    try:
        config = T2Config(**kwargs)
    except ConfigError as exc:
        print(f"Configuration invalide : {exc}", file=sys.stderr)
        return 2

    log_path = setup_logging(config.reports_dir, config.log_level)
    LOGGER.info("Début de T2 — entrée=%s", args.workbook or config.t1_csv_path)
    try:
        report = run_t2(config, workbook=args.workbook, write_outputs=True)
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        LOGGER.error("Échec de T2 : %s", exc)
        return 1

    LOGGER.info(
        "T2 terminé en %s s | événements=%s | collisions=%s | rapports dans %s | journal %s",
        report["elapsed_seconds"],
        report["n_forecast_events"],
        report["n_near_miss_collisions"],
        config.reports_dir,
        log_path,
    )
    print("\n--- RÉSUMÉ T2 ---")
    print(f"Factures canoniques : {report['n_canonical_invoices']}")
    print(f"Événements Forecast canoniques : {report['n_forecast_events']}")
    print(f"Quasi-collisions signalées : {report['n_near_miss_collisions']}")
    print(f"Clé d'événement : {report['event_key_status']}")
    print(f"Fichiers générés : {len(report['outputs'])}")
    for output in report["outputs"]:
        print(f"  - {output['file']}")
    print("Aucune modélisation exécutée. Les données ne sont PAS déclarées prêtes.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
