#!/usr/bin/env python
"""T5 — Validation temporelle : protocole gelé et partitions.

Références :
- Spécification étape T5 « Validation temporelle » ;
- guide §L1 (séparation temporelle, test final intact, données connues à
  chaque origine) ;
- TST-04, TST-13.

Ce script :
- lit la table canonique T3 et la copie T1 (lecture seule) ;
- construit les partitions sélection / calibration / test final ;
- recalcule les cibles de chaque partition à sa propre clôture (as-of) ;
- vérifie l'absence de recouvrement, de fuite de censure et de support ;
- écrit les tables, le protocole gelé et son empreinte dans ``data/t5/`` et
  ``data/reports/eda/``.

Aucun modèle n'est ajusté, aucun seuil n'est sélectionné et le test final n'est
pas utilisé pour choisir une méthode.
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
from typing import Any, Sequence

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import pandas as pd

from opencell_payment import __version__ as package_version
from opencell_payment.config import (
    DEFAULT_T5_CONFIG,
    T5Config,
    ConfigError,
)
from opencell_payment.invoice_attributes import build_invoice_descriptors
from opencell_payment.io import sha256_file
from opencell_payment.temporal import build_temporal_protocol_outputs

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.temporal_t5")

PROTOCOL_JSON = "t5_protocol.json"
ASSIGNMENTS_CSV = "t5_partition_assignments.csv"
MEMBERSHIP_CSV = "t5_main_partition_membership.csv"
FOLD_SUPPORT_CSV = "t5_fold_support.csv"
MAIN_SUPPORT_CSV = "t5_main_support.csv"
CHECKS_CSV = "t5_validation_checks.csv"
REPORT_MD = "t5_temporal_validation_report.md"
REPORT_JSON = "t5_temporal_validation_report.json"
LOG_FILENAME = "t5_temporal_validation_run.log"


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


def _jsonable(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(key): _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_jsonable(item) for item in value]
    if isinstance(value, (pd.Timestamp, datetime)):
        return pd.Timestamp(value).isoformat()
    if isinstance(value, (pd.Timedelta,)):
        return str(value)
    if pd.isna(value):
        return None
    if hasattr(value, "item"):
        try:
            return value.item()
        except (TypeError, ValueError):
            return str(value)
    return value


def _to_csv(frame: pd.DataFrame, path: Path) -> dict[str, Any]:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(path, index=False, encoding="utf-8", date_format="%Y-%m-%d")
    return {"file": str(path), "rows": int(len(frame)), "bytes": path.stat().st_size}


def _md_table(frame: pd.DataFrame, max_rows: int = 40) -> str:
    if frame.empty:
        return "*(vide)*\n"
    view = frame.head(max_rows)
    header = "| " + " | ".join(str(column) for column in view.columns) + " |"
    separator = "|" + "|".join(["---"] * len(view.columns)) + "|"
    lines = [header, separator]
    for _, row in view.iterrows():
        cells: list[str] = []
        for value in row.tolist():
            if isinstance(value, (list, tuple, dict)):
                cells.append(json.dumps(_jsonable(value), ensure_ascii=False))
            elif pd.isna(value):
                cells.append("")
            elif isinstance(value, float):
                cells.append(f"{value:.4g}")
            else:
                cells.append(str(value))
        lines.append("| " + " | ".join(cells) + " |")
    if len(frame) > max_rows:
        lines.append(
            f"| *… {len(frame) - max_rows} lignes supplémentaires dans le CSV* |"
            + "  |" * (len(view.columns) - 1)
        )
    return "\n".join(lines) + "\n"


def load_canonical(path: Path) -> pd.DataFrame:
    if not path.exists():
        raise FileNotFoundError(
            f"Table canonique T3 introuvable: {path}. Exécuter d'abord "
            "scripts/build_survival_targets.py."
        )
    frame = pd.read_csv(path, dtype="string", low_memory=False)
    required = {
        "canonical_invoice_id",
        "Source",
        "Invoice ID",
        "canonical_quality",
        "canonical_Invoice date",
        "canonical_Date paid",
        "payment_status_norm",
    }
    missing = sorted(required - set(frame.columns))
    if missing:
        raise ValueError(f"Table canonique incomplète: {missing}")
    return frame


def load_descriptors(path: Path) -> pd.DataFrame | None:
    if not path.exists():
        LOGGER.warning("Copie T1 absente (%s) : support client non calculé", path)
        return None
    frame = pd.read_csv(path, dtype="string", low_memory=False)
    return build_invoice_descriptors(frame)


def load_source_sha(path: Path) -> str | None:
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    source = payload.get("source") if isinstance(payload, dict) else None
    if not isinstance(source, dict):
        return None
    return source.get("sha256_after") or source.get("sha256_before")


def run(config: T5Config, source_audit_json: Path | None = None) -> dict[str, Any]:
    started = time.perf_counter()
    run_id = uuid.uuid4().hex[:12]
    generated_at = datetime.now(timezone.utc)
    LOGGER.info("T5 run %s | protocole=%s", run_id, config.protocol_id)

    canonical = load_canonical(config.canonical_csv_path)
    descriptors = load_descriptors(config.t1_csv_path)
    outputs = build_temporal_protocol_outputs(canonical, config, descriptors)
    checks = outputs["checks"]
    n_failed = int(checks["status"].ne("PASS").sum())

    payload = {
        "run_id": run_id,
        "generated_at_utc": generated_at.isoformat(),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "modeling_performed": False,
        "data_ready": False,
        "environment": {
            "python": platform.python_version(),
            "pandas": pd.__version__,
            "platform": platform.platform(),
        },
        "inputs": {
            "canonical_csv": str(config.canonical_csv_path),
            "canonical_sha256": sha256_file(config.canonical_csv_path),
            "t1_csv": str(config.t1_csv_path),
            "t1_sha256": sha256_file(config.t1_csv_path)
            if config.t1_csv_path.exists()
            else None,
            "source_workbook_sha256": load_source_sha(source_audit_json)
            if source_audit_json is not None
            else None,
        },
        "protocol": outputs["protocol_payload"],
        "counts": {
            "canonical_invoices": int(len(canonical)),
            "assignment_rows": int(len(outputs["assignments"])),
            "membership_rows": int(len(outputs["membership"])),
            "failed_checks": n_failed,
        },
        "main_support": outputs["main_support"].to_dict(orient="records"),
        "fold_support": outputs["fold_support"].to_dict(orient="records"),
        "checks": checks.to_dict(orient="records"),
        "duration_seconds": round(time.perf_counter() - started, 3),
    }

    config.t5_dir.mkdir(parents=True, exist_ok=True)
    config.reports_dir.mkdir(parents=True, exist_ok=True)
    (config.t5_dir / PROTOCOL_JSON).write_text(
        json.dumps(_jsonable(outputs["protocol_payload"]), indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    _to_csv(outputs["assignments"], config.t5_dir / ASSIGNMENTS_CSV)
    _to_csv(outputs["membership"], config.t5_dir / MEMBERSHIP_CSV)
    _to_csv(outputs["fold_support"], config.reports_dir / FOLD_SUPPORT_CSV)
    _to_csv(outputs["main_support"], config.reports_dir / MAIN_SUPPORT_CSV)
    _to_csv(checks, config.reports_dir / CHECKS_CSV)
    (config.reports_dir / REPORT_JSON).write_text(
        json.dumps(_jsonable(payload), indent=2, ensure_ascii=False), encoding="utf-8"
    )

    report = _render_report(payload, outputs)
    (config.reports_dir / REPORT_MD).write_text(report, encoding="utf-8")
    LOGGER.info(
        "T5 terminé | %d lignes affectées | %d contrôles en échec | %.3f s",
        len(outputs["assignments"]),
        n_failed,
        payload["duration_seconds"],
    )
    payload["files"] = {
        "protocol": str(config.t5_dir / PROTOCOL_JSON),
        "assignments": str(config.t5_dir / ASSIGNMENTS_CSV),
        "membership": str(config.t5_dir / MEMBERSHIP_CSV),
        "fold_support": str(config.reports_dir / FOLD_SUPPORT_CSV),
        "main_support": str(config.reports_dir / MAIN_SUPPORT_CSV),
        "checks": str(config.reports_dir / CHECKS_CSV),
        "report_md": str(config.reports_dir / REPORT_MD),
        "report_json": str(config.reports_dir / REPORT_JSON),
    }
    return payload


def _render_report(payload: dict[str, Any], outputs: dict[str, Any]) -> str:
    protocol = outputs["protocol_payload"]
    main_support = outputs["main_support"]
    fold_support = outputs["fold_support"]
    checks = outputs["checks"]
    lines = [
        "# T5 — Validation temporelle",
        "",
        f"- Run : `{payload['run_id']}`",
        f"- Généré : {payload['generated_at_utc']}",
        f"- Protocole : `{protocol['protocol_id']}`",
        f"- Empreinte protocole : `{protocol['protocol_fingerprint']}`",
        f"- Empreinte partitions principales : `{protocol['main_partition_fingerprint']}`",
        f"- Empreinte affectations : `{protocol['assignment_fingerprint']}`",
        f"- Modélisation exécutée : **non**",
        f"- Données déclarées prêtes : **non**",
        "",
        "## Blocs principaux",
        "",
        "Chaque facture canonique est affectée à un seul bloc. Les cibles sont",
        "recalculées à la clôture du bloc ; aucun paiement postérieur à cette",
        "clôture n'entre dans le train.",
        "",
        _md_table(main_support),
        "## Plis et partitions",
        "",
        "Le bloc de sélection contient deux plis internes. La calibration et le",
        "test final sont des blocs séparés et ne servent jamais à sélectionner",
        "une méthode ou un seuil.",
        "",
        _md_table(fold_support),
        "## Contrôles",
        "",
        _md_table(checks),
        "## Lecture",
        "",
        "- `T5-01` et `T5-03` garantissent qu'aucune facture n'est réutilisée",
        "  entre les blocs principaux ni entre train et évaluation d'un même pli.",
        "- `T5-05` garantit qu'aucun paiement postérieur à la clôture du train",
        "  n'est révélé dans un label `event=1`.",
        "- `T5-08`/`T5-09` vérifient le support minimal ; un échec doit être",
        "  traité comme un manque de données, pas contourné.",
        "- Le test final 2026 est gelé pour T5 et les étapes suivantes. Les",
        "  scores exploratoires T4 ne doivent pas être réutilisés pour choisir",
        "  un modèle.",
        "",
        "## Limites",
        "",
        "- Les snapshots historiques exacts ne sont pas disponibles : les cibles",
        "  sont recalculées depuis `Date paid` et recensurées à chaque clôture",
        "  (OD-10).",
        "- Le test final 2026 a déjà été observé par le holdout exploratoire T4",
        "  (baselines uniquement) ; aucun modèle de survie ni seuil n'a été",
        "  sélectionné sur ce holdout.",
        "- Aucun modèle, seuil ou intervalle n'est produit en T5.",
        "",
        "## Commande",
        "",
        "```bash",
        "python scripts/run_temporal_validation.py",
        "```",
        "",
    ]
    return "\n".join(lines)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    defaults = DEFAULT_T5_CONFIG
    parser = argparse.ArgumentParser(description="T5 — validation temporelle gelée")
    parser.add_argument("--canonical-csv", type=Path, default=defaults.canonical_csv_path)
    parser.add_argument("--t1-csv", type=Path, default=defaults.t1_csv_path)
    parser.add_argument("--t5-dir", type=Path, default=defaults.t5_dir)
    parser.add_argument("--reports-dir", type=Path, default=defaults.reports_dir)
    parser.add_argument(
        "--source-audit-json", type=Path, default=defaults.source_audit_json
    )
    parser.add_argument("--log-level", default=defaults.log_level)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        config = T5Config(
            canonical_csv_path=args.canonical_csv,
            t1_csv_path=args.t1_csv,
            t5_dir=args.t5_dir,
            reports_dir=args.reports_dir,
            source_audit_json=args.source_audit_json,
            log_level=str(args.log_level).upper(),
        )
    except ConfigError as error:
        print(f"Configuration T5 invalide: {error}", file=sys.stderr)
        return 2
    setup_logging(config.reports_dir, config.log_level)
    try:
        payload = run(config, args.source_audit_json)
    except (OSError, ValueError, ConfigError) as error:
        LOGGER.error("T5 interrompu: %s", error)
        return 1
    return 0 if payload["counts"]["failed_checks"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
