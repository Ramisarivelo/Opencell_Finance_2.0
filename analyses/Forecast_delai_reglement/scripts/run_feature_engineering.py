#!/usr/bin/env python
"""T6 — Features as-of, dictionnaire et contrôles anti-fuite.

Références :
- Spécification étape T6 « Features » ;
- guide §H (disponibilité à l'origine, historique client, tests anti-fuite) ;
- BR-09 (Date paid interdite en X), TST-03 (absence de fuite).

Ce script lit la copie T1, la table canonique T3 et les affectations T5, puis :
- construit les attributs statiques de facture (sans montants ni devise) ;
- calcule l'historique client à la veille de chaque facture, en excluant la
  facture cible de son propre historique ;
- joint ces features aux partitions T5 sans modifier les cibles ;
- vérifie l'absence de colonnes interdites et l'invariance à une modification
  de paiements futurs ;
- écrit le dictionnaire, les jeux par partition et le rapport T6.

Aucun modèle n'est ajusté et aucune valeur n'est imputée.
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
    DEFAULT_T6_CONFIG,
    ConfigError,
    T6Config,
)
from opencell_payment.features import (
    CANONICAL_INVOICE_ID,
    PRIMARY_FEATURE_COLUMNS,
    attach_features,
    build_history_features,
    build_static_invoice_features,
    feature_dictionary_frame,
    future_payment_invariance,
    validate_feature_dataset,
)
from opencell_payment.io import sha256_file

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.features_t6")

DATASET_CSV = "t6_features_by_partition.csv"
DICTIONARY_CSV = "t6_feature_dictionary.csv"
HISTORY_CSV = "t6_history_features.csv"
CHECKS_CSV = "t6_feature_checks.csv"
SUMMARY_JSON = "t6_feature_summary.json"
REPORT_MD = "t6_feature_report.md"
REPORT_JSON = "t6_feature_report.json"
LOG_FILENAME = "t6_feature_run.log"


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
    if isinstance(value, pd.Timedelta):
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


def _md_table(frame: pd.DataFrame, max_rows: int = 30) -> str:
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
            f"| *... {len(frame) - max_rows} lignes supplémentaires dans le CSV* |"
            + "  |" * (len(view.columns) - 1)
        )
    return "\n".join(lines) + "\n"


def _sha(path: Path) -> str | None:
    return sha256_file(path) if path.exists() else None


def _read_csv(path: Path, required: Sequence[str], context: str) -> pd.DataFrame:
    if not path.exists():
        raise FileNotFoundError(f"{context}: fichier introuvable {path}")
    frame = pd.read_csv(path, dtype="string", low_memory=False)
    missing = sorted(set(required) - set(frame.columns))
    if missing:
        raise ValueError(f"{context}: colonnes absentes {missing}")
    return frame


def load_inputs(config: T6Config) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    t1 = _read_csv(
        config.t1_csv_path,
        [
            "Source",
            "Invoice ID",
            "TransType",
            "End customer",
            "Billable customer",
            "Revenue category",
            "Revenue sub-category",
            "Payment terms",
            "Long code",
            "Project",
            "Date payment expected",
        ],
        "T1",
    )
    canonical = _read_csv(
        config.canonical_csv_path,
        [
            CANONICAL_INVOICE_ID,
            "Source",
            "Invoice ID",
            "canonical_Invoice date",
            "canonical_Date paid",
        ],
        "T3 canonique",
    )
    assignments = _read_csv(
        config.assignments_csv_path,
        [
            "partition_id",
            "block",
            "fold_id",
            "role",
            "cutoff_date",
            "target_id",
            CANONICAL_INVOICE_ID,
            "Source",
            "Invoice ID",
            "invoice_date",
            "target_state",
            "event",
            "duration_days",
            "model_eligible",
        ],
        "T5 affectations",
    )
    return t1, canonical, assignments


def build_history_base(canonical: pd.DataFrame, static_features: pd.DataFrame) -> pd.DataFrame:
    required = [
        CANONICAL_INVOICE_ID,
        "Source",
        "Invoice ID",
        "canonical_Invoice date",
        "canonical_Date paid",
    ]
    missing = [c for c in required if c not in canonical.columns]
    if missing:
        raise ValueError(f"build_history_base: colonnes absentes {missing}")
    base = canonical.loc[:, required].merge(
        static_features.loc[:, ["Source", "Invoice ID", "client_id", "revenue_category"]],
        on=["Source", "Invoice ID"],
        how="left",
        validate="1:1",
    )
    if base["client_id"].isna().all():
        raise RuntimeError("build_history_base: aucun client statique joint")
    if base[CANONICAL_INVOICE_ID].duplicated().any():
        raise ValueError("build_history_base: identifiants canoniques dupliqués")
    return base.rename(
        columns={
            "canonical_Invoice date": "invoice_date",
            "canonical_Date paid": "date_paid",
        }
    )


def _block_counts(dataset: pd.DataFrame) -> dict[str, int]:
    if "block" not in dataset.columns:
        return {}
    return {
        str(key): int(value)
        for key, value in dataset.groupby("block", dropna=False).size().items()
    }


def run(config: T6Config) -> dict[str, Any]:
    started = time.perf_counter()
    run_id = uuid.uuid4().hex[:12]
    generated_at = datetime.now(timezone.utc)
    LOGGER.info("T6 run %s | version=%s", run_id, config.feature_version)

    t1, canonical, assignments = load_inputs(config)
    LOGGER.info(
        "Entrées: T1=%d lignes, canonique=%d, affectations=%d",
        len(t1),
        len(canonical),
        len(assignments),
    )

    static_features = build_static_invoice_features(
        t1,
        sources=config.historical_sources,
        transtype=config.historical_transtype,
    )
    LOGGER.info("Attributs statiques: %d factures", len(static_features))

    history_base = build_history_base(canonical, static_features)
    history_features = build_history_features(
        history_base,
        recent_window_days=config.recent_window_days,
        late_threshold_days=config.late_threshold_days,
    )
    dataset = attach_features(assignments, static_features, history_features)
    dataset["feature_version"] = config.feature_version
    LOGGER.info("Jeu de features: %d lignes x %d colonnes", *dataset.shape)

    checks = validate_feature_dataset(dataset)
    invariant, differences = future_payment_invariance(
        history_base,
        config.leakage_pivot_date,
        recent_window_days=config.recent_window_days,
        late_threshold_days=config.late_threshold_days,
    )
    checks.loc[len(checks)] = {
        "check_id": "T6-10",
        "status": "PASS" if invariant else "FAIL",
        "detail": (
            f"paiements futurs modifiés après {config.leakage_pivot_date}: "
            f"{differences} différence(s) sur les features passées"
        ),
    }
    failed_checks = int(checks["status"].eq("FAIL").sum())

    config.t6_dir.mkdir(parents=True, exist_ok=True)
    partition_outputs: dict[str, dict[str, Any]] = {}
    for partition_id, subset in dataset.groupby("partition_id", sort=True, dropna=False):
        safe_name = "".join(
            character if character.isalnum() or character in "-_." else "_"
            for character in str(partition_id)
        )
        partition_outputs[str(partition_id)] = _to_csv(
            subset,
            config.t6_dir / "partitions" / f"{safe_name}.csv",
        )
    outputs = {
        "dataset": _to_csv(dataset, config.t6_dir / DATASET_CSV),
        "dictionary": _to_csv(feature_dictionary_frame(), config.t6_dir / DICTIONARY_CSV),
        "history": _to_csv(history_features, config.t6_dir / HISTORY_CSV),
        "checks": _to_csv(checks, config.t6_dir / CHECKS_CSV),
        "partitions": partition_outputs,
    }

    eligible = dataset["model_eligible"].astype("string").str.lower().isin({"true", "1"})
    summary = {
        "run_id": run_id,
        "generated_at": generated_at.isoformat(),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "feature_version": config.feature_version,
        "modeling_performed": False,
        "counts": {
            "t1_rows": int(len(t1)),
            "canonical_invoices": int(len(canonical)),
            "assignments": int(len(assignments)),
            "dataset_rows": int(len(dataset)),
            "eligible_rows": int(eligible.sum()),
            "rows_with_history": int(dataset["history_available"].astype("string").str.lower().eq("true").sum()),
            "rows_without_history": int(dataset["history_available"].astype("string").str.lower().ne("true").sum()),
            "primary_features": len(PRIMARY_FEATURE_COLUMNS),
            "partitions": int(dataset["partition_id"].nunique()),
            "failed_checks": failed_checks,
        },
        "blocks": _block_counts(dataset),
        "leakage": {
            "pivot_date": config.leakage_pivot_date,
            "future_payment_shift_days": 90,
            "differences": differences,
            "status": "PASS" if invariant else "FAIL",
        },
        "inputs": {
            "t1_csv": str(config.t1_csv_path),
            "t1_sha256": _sha(config.t1_csv_path),
            "canonical_csv": str(config.canonical_csv_path),
            "canonical_sha256": _sha(config.canonical_csv_path),
            "assignments_csv": str(config.assignments_csv_path),
            "assignments_sha256": _sha(config.assignments_csv_path),
        },
        "outputs": outputs,
        "checks": checks.to_dict("records"),
        "runtime_seconds": round(time.perf_counter() - started, 1),
        "environment": {
            "python": platform.python_version(),
            "pandas": pd.__version__,
            "platform": platform.platform(),
        },
    }

    report_json = config.reports_dir / REPORT_JSON
    report_md = config.reports_dir / REPORT_MD
    summary_json = config.t6_dir / SUMMARY_JSON
    config.reports_dir.mkdir(parents=True, exist_ok=True)
    for path in (report_json, summary_json):
        path.write_text(
            json.dumps(_jsonable(summary), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    block_table = pd.DataFrame(
        [{"block": key, "rows": value} for key, value in summary["blocks"].items()]
    )
    markdown = "\n".join(
        [
            "# T6 — Features as-of",
            "",
            f"- Run : `{run_id}`",
            f"- Version : `{config.feature_version}`",
            f"- Date : {generated_at.isoformat()}",
            f"- Durée : {summary['runtime_seconds']} s",
            "",
            "## Volumétrie",
            "",
            f"- Factures canoniques : **{len(canonical):,}**",
            f"- Affectations T5 : **{len(assignments):,}**",
            f"- Lignes de features : **{len(dataset):,}**",
            f"- Lignes éligibles au modèle : **{int(eligible.sum()):,}**",
            f"- Features primaires : **{len(PRIMARY_FEATURE_COLUMNS)}**",
            f"- Lignes avec historique client : **{summary['counts']['rows_with_history']:,}**",
            f"- Partitions écrites : **{summary['counts']['partitions']}**",
            "",
            "## Contrôles",
            "",
            f"- Échecs : **{failed_checks}**",
            f"- Invariance aux paiements futurs : **{summary['leakage']['status']}** "
            f"({differences} différence(s))",
            "",
            _md_table(checks),
            "## Répartition par bloc",
            "",
            _md_table(block_table),
            "## Limites",
            "",
            "- Aucune imputation : les valeurs manquantes restent visibles pour T7/T8.",
            "- Aucun montant, devise, statut ou date de paiement n'entre dans X.",
            "- L'as-of reste reconstruit depuis `Date paid` (OD-10), sans snapshot natif.",
            "- Aucun modèle, seuil ou prédiction n'est produit en T6.",
            "",
        ]
    )
    report_md.write_text(markdown, encoding="utf-8")

    LOGGER.info(
        "T6 terminé: %d lignes, %d échec(s), %s",
        len(dataset),
        failed_checks,
        "PASS" if failed_checks == 0 else "FAIL",
    )
    return summary


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="T6 — Features as-of et anti-fuite")
    parser.add_argument("--t1-csv", type=Path, default=DEFAULT_T6_CONFIG.t1_csv_path)
    parser.add_argument("--canonical-csv", type=Path, default=DEFAULT_T6_CONFIG.canonical_csv_path)
    parser.add_argument(
        "--assignments-csv",
        type=Path,
        default=DEFAULT_T6_CONFIG.assignments_csv_path,
    )
    parser.add_argument("--t6-dir", type=Path, default=DEFAULT_T6_CONFIG.t6_dir)
    parser.add_argument("--reports-dir", type=Path, default=DEFAULT_T6_CONFIG.reports_dir)
    parser.add_argument("--feature-version", default=DEFAULT_T6_CONFIG.feature_version)
    parser.add_argument("--recent-window-days", type=int, default=DEFAULT_T6_CONFIG.recent_window_days)
    parser.add_argument("--late-threshold-days", type=int, default=DEFAULT_T6_CONFIG.late_threshold_days)
    parser.add_argument("--leakage-pivot-date", default=DEFAULT_T6_CONFIG.leakage_pivot_date)
    parser.add_argument("--log-level", default=DEFAULT_T6_CONFIG.log_level)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        config = T6Config(
            t1_csv_path=args.t1_csv,
            canonical_csv_path=args.canonical_csv,
            assignments_csv_path=args.assignments_csv,
            t6_dir=args.t6_dir,
            reports_dir=args.reports_dir,
            feature_version=args.feature_version,
            recent_window_days=args.recent_window_days,
            late_threshold_days=args.late_threshold_days,
            leakage_pivot_date=args.leakage_pivot_date,
            log_level=args.log_level,
        )
    except ConfigError as exc:
        print(f"Configuration invalide: {exc}", file=sys.stderr)
        return 2
    setup_logging(config.reports_dir, config.log_level)
    try:
        summary = run(config)
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        LOGGER.error("T6 interrompu: %s", exc)
        return 1
    return 0 if summary["counts"]["failed_checks"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
