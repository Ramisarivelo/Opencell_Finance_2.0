#!/usr/bin/env python
"""T10 - intervalles P10-P90, calibration et couverture empirique.

References :
- Specification etape T10 : intervalles, calibration et couverture ;
- guide J3 : evaluation hors test et metriques reproductibles ;
- D-T5-04 : le test final 2026 reste gele.

Ce script :
- lit les predictions de developpement T9 (KM, RSF) et T8 (Cox P10/P90) ;
- ajuste une calibration unilaterale des intervalles sur le bloc selection ;
- evalue la couverture brute et calibree sur S1, S2 et calibration 2025 ;
- publie les couvertures par methode, profil client et horizon ;
- exclut le test final 2026 de tout ajustement et de tout score.
"""

from __future__ import annotations

import argparse
import json
import logging
import platform
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

from opencell_payment import __version__ as package_version
from opencell_payment.config import (
    DEFAULT_T10_CONFIG,
    T7_KM_VERSION,
    T8_COX_VERSION,
    T9_RSF_VERSION,
    ConfigError,
    T10Config,
)
from opencell_payment.intervals import (
    INTERVAL_METHODS,
    IntervalCalibration,
    IntervalSpec,
    apply_interval_calibration,
    fit_interval_calibration,
    get_interval_spec,
    history_bucket,
    horizon_bucket,
    summarize_intervals,
)
from opencell_payment.io import sha256_file

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.intervals_t10")

PREDICTIONS_CSV = "t10_interval_predictions_dev.csv"
PARAMETERS_CSV = "t10_calibration_parameters.csv"
PARTITION_CSV = "t10_coverage_by_partition.csv"
SEGMENT_CSV = "t10_coverage_by_segment.csv"
CHECKS_CSV = "t10_checks.csv"
SUMMARY_JSON = "t10_summary.json"
REPORT_MD = "t10_interval_report.md"
REPORT_JSON = "t10_interval_report.json"
LOG_FILENAME = "t10_interval_run.log"

METHOD_VERSIONS: dict[str, str] = {
    "KM": T7_KM_VERSION,
    "COX": T8_COX_VERSION,
    "RSF": T9_RSF_VERSION,
}

REQUIRED_T9_COLUMNS: tuple[str, ...] = (
    "partition_id",
    "block",
    "fold_id",
    "role",
    "fit_partition_id",
    "eval_partition_id",
    "cutoff_date",
    "canonical_invoice_id",
    "invoice_date",
    "duration_days",
    "event",
    "client_n_prior_observed",
    "revenue_category",
    "km_P10",
    "km_P50",
    "km_P90",
    "rsf_P10",
    "rsf_P50",
    "rsf_P90",
)

BASE_COLUMNS: tuple[str, ...] = (
    "partition_id",
    "block",
    "fold_id",
    "role",
    "fit_partition_id",
    "eval_partition_id",
    "cutoff_date",
    "canonical_invoice_id",
    "client_id",
    "revenue_category",
    "invoice_date",
    "fit_cutoff",
    "horizon_days",
    "horizon_bucket",
    "history_bucket",
    "event",
    "duration_days",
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


def _jsonable(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {str(key): _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, np.ndarray)):
        return [_jsonable(item) for item in value]
    if isinstance(value, (pd.Timestamp, datetime)):
        return pd.Timestamp(value).isoformat()
    if isinstance(value, pd.Timedelta):
        return str(value)
    if value is pd.NA or value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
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
            if isinstance(value, (list, tuple, dict, np.ndarray)):
                cells.append(json.dumps(_jsonable(value), ensure_ascii=False))
            elif value is None or (isinstance(value, float) and not np.isfinite(value)):
                cells.append("")
            elif isinstance(value, float):
                cells.append(f"{value:.4g}")
            else:
                cells.append(str(value))
        lines.append("| " + " | ".join(cells) + " |")
    if len(frame) > max_rows:
        lines.append(
            f"| *... {len(frame) - max_rows} lignes supplementaires dans le CSV* |"
            + "  |" * (len(view.columns) - 1)
        )
    return "\n".join(lines) + "\n"


def _sha(path: Path) -> str | None:
    return sha256_file(path) if path.exists() else None


def _check_row(check_id: str, status: bool, detail: str) -> dict[str, object]:
    return {"check_id": check_id, "status": "PASS" if status else "FAIL", "detail": detail}


def _read_t9_predictions(path: Path) -> pd.DataFrame:
    if not path.exists():
        raise FileNotFoundError(f"T10: predictions T9 introuvables {path}")
    frame = pd.read_csv(path, low_memory=False)
    missing = sorted(set(REQUIRED_T9_COLUMNS) - set(frame.columns))
    if missing:
        raise ValueError(f"T10: colonnes T9 absentes {missing}")
    return frame


def _read_cox_intervals(path: Path) -> pd.DataFrame:
    if not path.exists():
        raise FileNotFoundError(f"T10: predictions Cox T8 introuvables {path}")
    frame = pd.read_csv(path, low_memory=False)
    required = {"partition_id", "canonical_invoice_id", "cox_P10", "cox_P90"}
    missing = sorted(required - set(frame.columns))
    if missing:
        raise ValueError(f"T10: colonnes Cox absentes {missing}")
    columns = ["partition_id", "canonical_invoice_id", "cox_P10", "cox_P90"]
    return frame.loc[:, columns].copy()


def _read_fit_cutoffs(path: Path) -> pd.DataFrame:
    if not path.exists():
        raise FileNotFoundError(f"T10: ajustements T9 introuvables {path}")
    frame = pd.read_csv(path, low_memory=False)
    required = {"fit_partition_id", "fit_cutoff"}
    missing = sorted(required - set(frame.columns))
    if missing:
        raise ValueError(f"T10: colonnes d'ajustement absentes {missing}")
    cutoffs = (
        frame.loc[:, ["fit_partition_id", "fit_cutoff"]]
        .drop_duplicates("fit_partition_id")
        .copy()
    )
    cutoffs["fit_cutoff"] = pd.to_datetime(cutoffs["fit_cutoff"], errors="coerce")
    if cutoffs["fit_cutoff"].isna().any():
        raise ValueError("T10: fit_cutoff manquant dans les ajustements T9")
    return cutoffs


def prepare_predictions(
    t9_path: Path,
    cox_path: Path,
    fits_path: Path,
) -> pd.DataFrame:
    """Assemble les intervalles KM, Cox et RSF sur les memes factures."""

    work = _read_t9_predictions(t9_path)
    cox = _read_cox_intervals(cox_path)
    work = work.merge(
        cox,
        on=["partition_id", "canonical_invoice_id"],
        how="left",
        validate="one_to_one",
    )
    cutoffs = _read_fit_cutoffs(fits_path)
    work = work.merge(cutoffs, on="fit_partition_id", how="left", validate="many_to_one")
    if work["fit_cutoff"].isna().any():
        raise ValueError("T10: fit_cutoff non joint pour certaines lignes")
    for column in ("invoice_date", "cutoff_date", "fit_cutoff"):
        work[column] = pd.to_datetime(work[column], errors="coerce")
    work["event"] = pd.to_numeric(work["event"], errors="coerce")
    work["duration_days"] = pd.to_numeric(work["duration_days"], errors="coerce")
    work["horizon_days"] = (work["invoice_date"] - work["fit_cutoff"]).dt.days
    work["horizon_bucket"] = horizon_bucket(work["horizon_days"])
    work["history_bucket"] = history_bucket(work["client_n_prior_observed"])
    work["revenue_category"] = (
        work["revenue_category"].astype("string").fillna("MISSING").replace("", "MISSING")
    )
    if "client_id" not in work.columns:
        work["client_id"] = pd.NA
    return work


def _build_long_predictions(
    frame: pd.DataFrame,
    calibrations: Mapping[str, IntervalCalibration],
    config: T10Config,
) -> pd.DataFrame:
    frames: list[pd.DataFrame] = []
    for method in INTERVAL_METHODS:
        spec = get_interval_spec(method)
        calibration = calibrations[method]
        applied = apply_interval_calibration(frame, spec, calibration)
        part = applied.loc[:, [column for column in BASE_COLUMNS if column in applied.columns]].copy()
        part["method"] = method
        # Conserver la portée de calibration produite par apply_interval_calibration.
        part["calibration_scope"] = applied["calibration_scope"]
        part["method_version"] = METHOD_VERSIONS[method]
        part["interval_version"] = config.interval_version
        part["P10"] = applied[spec.lower_column]
        part["P50"] = applied[spec.median_column]
        part["P90"] = applied[spec.upper_column]
        part["raw_P10_date"] = pd.to_datetime(
            applied.get(f"{spec.lower_column}_date", pd.NaT), errors="coerce"
        )
        part["raw_P90_date"] = pd.to_datetime(
            applied.get(f"{spec.upper_column}_date", pd.NaT), errors="coerce"
        )
        part["raw_lower_status"] = applied.get(
            f"{spec.lower_column}_status", pd.Series(pd.NA, index=applied.index)
        )
        part["raw_upper_status"] = applied.get(
            f"{spec.upper_column}_status", pd.Series(pd.NA, index=applied.index)
        )
        for column in (
            "cal_P10",
            "cal_P50",
            "cal_P90",
            "cal_P10_date",
            "cal_P90_date",
            "raw_width",
            "cal_width",
            "raw_covered",
            "cal_covered",
            "raw_lower_miss",
            "raw_upper_miss",
            "cal_lower_miss",
            "cal_upper_miss",
            "interval_available",
            "calibration_available",
            "delta_low",
            "delta_high",
            "nominal_coverage",
        ):
            part[column] = applied[column]
        frames.append(part)
    long = pd.concat(frames, ignore_index=True, sort=False)
    long["calibration_fit_scope"] = long["calibration_scope"]
    long["evaluation_scope"] = np.where(
        long["block"].eq(config.calibration_block),
        "in_calibration_sample",
        "out_of_sample",
    )
    long["coverage_zone_ok"] = long["cal_coverage"].between(
        config.coverage_lower_bound, config.coverage_upper_bound, inclusive="both"
    ) if "cal_coverage" in long.columns else False
    return long


def _build_segment_summary(
    long: pd.DataFrame,
    config: T10Config,
) -> pd.DataFrame:
    evaluation = long.loc[long["block"].eq(config.evaluation_block)].copy()
    segments: list[pd.DataFrame] = []
    for profile_type, column in (
        ("revenue_category", "revenue_category"),
        ("history", "history_bucket"),
        ("horizon", "horizon_bucket"),
    ):
        summary = summarize_intervals(
            evaluation,
            ["method", column],
            nominal_coverage=config.nominal_coverage,
        )
        if summary.empty:
            continue
        summary["profile_type"] = profile_type
        summary["segment"] = summary[column].astype("string")
        summary["support_ok"] = summary["n_intervals"] >= config.profile_min_observations
        segments.append(
            summary.loc[
                :,
                [
                    "profile_type",
                    "segment",
                    "method",
                    "n_rows",
                    "n_events",
                    "n_censored_excluded",
                    "n_intervals",
                    "raw_coverage",
                    "raw_coverage_gap",
                    "raw_lower_miss_rate",
                    "raw_upper_miss_rate",
                    "raw_width_median",
                    "cal_coverage",
                    "cal_coverage_gap",
                    "cal_lower_miss_rate",
                    "cal_upper_miss_rate",
                    "cal_width_median",
                    "delta_low",
                    "delta_high",
                    "support_ok",
                ],
            ]
        )
    if not segments:
        return pd.DataFrame()
    return pd.concat(segments, ignore_index=True, sort=False)


def _build_parameters_table(
    stability: pd.DataFrame,
    selected: Mapping[str, IntervalCalibration],
    config: T10Config,
) -> pd.DataFrame:
    rows = stability.copy()
    selected_rows = pd.DataFrame([calibration.as_dict() for calibration in selected.values()])
    selected_rows["is_selected"] = True
    if not rows.empty:
        rows["is_selected"] = rows["fit_scope"].eq("selection")
        rows = rows.loc[~rows["fit_scope"].eq("selection")]
        rows = pd.concat([selected_rows, rows], ignore_index=True, sort=False)
    else:
        rows = selected_rows
    rows["interval_version"] = config.interval_version
    return rows.sort_values(["method", "is_selected", "fit_scope"], ascending=[True, False, True])


def _build_checks(
    frame: pd.DataFrame,
    long: pd.DataFrame,
    selected: Mapping[str, IntervalCalibration],
    parameters: pd.DataFrame,
    partition_summary: pd.DataFrame,
    config: T10Config,
) -> pd.DataFrame:
    checks: list[dict[str, object]] = []
    test_rows = int(frame["block"].eq("test").sum())
    checks.append(
        _check_row("T10-01", test_rows == 0, f"lignes test 2026 dans les entrees: {test_rows}")
    )

    fit_scopes = set(parameters.loc[:, "fit_scope"].astype(str))
    calibration_only_selection = fit_scopes.issubset({"selection", "S1", "S2"})
    checks.append(
        _check_row(
            "T10-02",
            calibration_only_selection,
            f"portees de calibration: {sorted(fit_scopes)}",
        )
    )

    checks.append(
        _check_row(
            "T10-03",
            set(selected) == set(INTERVAL_METHODS),
            f"methodes calibrees: {sorted(selected)}",
        )
    )

    finite = parameters.loc[:, ["delta_low", "delta_high"]].apply(
        lambda column: np.isfinite(pd.to_numeric(column, errors="coerce"))
    )
    checks.append(
        _check_row(
            "T10-04",
            bool(finite.all().all()),
            f"parametres non finis: {int((~finite).sum().sum())}",
        )
    )

    ordered = long.loc[long["calibration_available"]]
    bad_order = ordered.loc[
        ~(
            ordered["cal_P10"].le(ordered["cal_P50"])
            & ordered["cal_P50"].le(ordered["cal_P90"])
        )
    ]
    checks.append(
        _check_row(
            "T10-05",
            bad_order.empty,
            f"intervalles calibres non ordonnes: {len(bad_order)}",
        )
    )

    negative_width = ordered.loc[pd.to_numeric(ordered["cal_width"], errors="coerce").lt(0)]
    checks.append(
        _check_row(
            "T10-06",
            negative_width.empty,
            f"largeurs calibrees negatives: {len(negative_width)}",
        )
    )

    paired = summarize_intervals(
        long, ["method", "partition_id"], nominal_coverage=config.nominal_coverage
    )
    mismatched = paired.loc[
        pd.to_numeric(paired["n_intervals"], errors="coerce").ne(
            paired["n_intervals"].astype("Int64")
        )
    ]
    paired_ok = paired["n_intervals"].notna().all()
    if paired_ok:
        raw_counts = (
            long.loc[long["interval_available"]]
            .groupby(["method", "partition_id"], dropna=False)
            .size()
        )
        cal_counts = (
            long.loc[long["calibration_available"]]
            .groupby(["method", "partition_id"], dropna=False)
            .size()
        )
        paired_ok = bool(raw_counts.sort_index().equals(cal_counts.sort_index()))
    checks.append(
        _check_row(
            "T10-07",
            paired_ok,
            "support brut et calibre identique sur chaque partition" if paired_ok else "support divergent",
        )
    )

    observed_selection = frame.loc[
        frame["block"].eq(config.calibration_block) & frame["event"].eq(1)
    ]
    expected = {}
    for method in INTERVAL_METHODS:
        spec = get_interval_spec(method)
        expected[method] = int(
            observed_selection.loc[
                :,
                [spec.lower_column, spec.median_column, spec.upper_column],
            ]
            .notna()
            .all(axis=1)
            .sum()
        )
    calibration_support_ok = all(
        selected[method].n_calibration == expected[method] for method in INTERVAL_METHODS
    )
    checks.append(
        _check_row(
            "T10-08",
            calibration_support_ok,
            f"observations de calibration: {[(method, selected[method].n_calibration, expected[method]) for method in INTERVAL_METHODS]}",
        )
    )

    cal_rows = partition_summary.loc[partition_summary["block"].eq(config.evaluation_block)]
    zone_ok = bool(
        len(cal_rows) == len(INTERVAL_METHODS)
        and cal_rows["cal_coverage"].notna().all()
        and cal_rows["cal_coverage"].between(
            config.coverage_lower_bound, config.coverage_upper_bound, inclusive="both"
        ).all()
    )
    checks.append(
        _check_row(
            "T10-09",
            zone_ok,
            "couvertures calibrees 2025: "
            + ", ".join(
                f"{row.method}={row.cal_coverage:.3f}"
                for row in cal_rows.itertuples(index=False)
            ),
        )
    )

    return pd.DataFrame(checks)


def _plot_coverage(
    summary: pd.DataFrame,
    config: T10Config,
    figures_dir: Path,
) -> list[Path]:
    figures_dir.mkdir(parents=True, exist_ok=True)
    cal = summary.loc[summary["block"].eq(config.evaluation_block)].copy()
    order = [method for method in INTERVAL_METHODS if method in set(cal["method"])]
    cal = cal.set_index("method").loc[order].reset_index()
    x = np.arange(len(cal))
    width = 0.38
    fig, ax = plt.subplots(figsize=(8.4, 4.8))
    ax.bar(x - width / 2, cal["raw_coverage"], width, label="Brut", color="#9aa5b1")
    ax.bar(x + width / 2, cal["cal_coverage"], width, label="Calibre", color="#1f6f8b")
    ax.axhline(config.nominal_coverage, color="#c0392b", linestyle="--", linewidth=1.2, label="Nominal 80 %")
    ax.axhspan(
        config.coverage_lower_bound,
        config.coverage_upper_bound,
        color="#f1c40f",
        alpha=0.12,
        label="Zone 75-85 %",
    )
    ax.set_xticks(x)
    ax.set_xticklabels(cal["method"])
    ax.set_ylim(0, 1)
    ax.set_ylabel("Couverture empirique")
    ax.set_title("T10 - couverture des intervalles P10-P90 sur calibration 2025")
    ax.legend(loc="lower right", fontsize=8)
    fig.tight_layout()
    path = figures_dir / "t10_coverage_calibration.png"
    fig.savefig(path, dpi=150)
    plt.close(fig)
    return [path]


def _plot_width(
    summary: pd.DataFrame,
    config: T10Config,
    figures_dir: Path,
) -> list[Path]:
    cal = summary.loc[summary["block"].eq(config.evaluation_block)].copy()
    order = [method for method in INTERVAL_METHODS if method in set(cal["method"])]
    cal = cal.set_index("method").loc[order].reset_index()
    x = np.arange(len(cal))
    width = 0.38
    fig, ax = plt.subplots(figsize=(8.4, 4.6))
    ax.bar(x - width / 2, cal["raw_width_median"], width, label="Brut", color="#9aa5b1")
    ax.bar(x + width / 2, cal["cal_width_median"], width, label="Calibre", color="#1f6f8b")
    ax.set_xticks(x)
    ax.set_xticklabels(cal["method"])
    ax.set_ylabel("Largeur mediane (jours)")
    ax.set_title("T10 - largeur mediane des intervalles sur calibration 2025")
    ax.legend(loc="upper left", fontsize=8)
    fig.tight_layout()
    path = figures_dir / "t10_width_calibration.png"
    fig.savefig(path, dpi=150)
    plt.close(fig)
    return [path]


def _plot_horizon(
    segments: pd.DataFrame,
    config: T10Config,
    figures_dir: Path,
) -> list[Path]:
    data = segments.loc[segments["profile_type"].eq("horizon")].copy()
    if data.empty:
        return []
    order = ["0-30", "31-90", "91-180", "181-365", ">365", "<0", "MISSING"]
    data["segment"] = pd.Categorical(data["segment"], categories=order, ordered=True)
    data = data.sort_values(["segment", "method"])
    fig, ax = plt.subplots(figsize=(8.8, 4.8))
    for method in INTERVAL_METHODS:
        subset = data.loc[data["method"].eq(method)]
        if subset.empty:
            continue
        ax.plot(
            subset["segment"].astype(str),
            subset["cal_coverage"],
            marker="o",
            label=f"{method} calibre",
        )
        ax.plot(
            subset["segment"].astype(str),
            subset["raw_coverage"],
            marker="o",
            linestyle=":",
            alpha=0.65,
            label=f"{method} brut",
        )
    ax.axhline(config.nominal_coverage, color="#c0392b", linestyle="--", linewidth=1.2)
    ax.set_ylim(0, 1)
    ax.set_xlabel("Horizon entre ajustement et facture (jours)")
    ax.set_ylabel("Couverture empirique")
    ax.set_title("T10 - couverture par horizon sur calibration 2025")
    ax.legend(loc="lower right", fontsize=7, ncol=2)
    fig.tight_layout()
    path = figures_dir / "t10_coverage_horizon.png"
    fig.savefig(path, dpi=150)
    plt.close(fig)
    return [path]


def _write_report(
    summary: Mapping[str, Any],
    params: pd.DataFrame,
    partition_summary: pd.DataFrame,
    segments: pd.DataFrame,
    checks: pd.DataFrame,
    reports_dir: Path,
) -> tuple[Path, Path]:
    reports_dir.mkdir(parents=True, exist_ok=True)
    report_json = reports_dir / REPORT_JSON
    report_json.write_text(
        json.dumps(_jsonable(summary), indent=2, ensure_ascii=False), encoding="utf-8"
    )
    cal = partition_summary.loc[partition_summary["block"].eq("calibration")].copy()
    cal_view = cal.loc[
        :,
        [
            "method",
            "n_intervals",
            "raw_coverage",
            "cal_coverage",
            "raw_width_median",
            "cal_width_median",
            "delta_low",
            "delta_high",
        ],
    ]
    segment_view = segments.loc[
        segments["profile_type"].eq("horizon") & segments["support_ok"]
    ].loc[
        :,
        [
            "method",
            "segment",
            "n_intervals",
            "raw_coverage",
            "cal_coverage",
            "cal_width_median",
        ],
    ]
    lines = [
        "# T10 - Intervalles P10-P90 et calibration",
        "",
        f"- Version : `{summary['interval_version']}`",
        f"- Run : `{summary['run_id']}`",
        f"- Genere : {summary['generated_at']}",
        f"- Couverture nominale : {summary['nominal_coverage']:.0%}",
        f"- Zone publiee : {summary['coverage_lower_bound']:.0%} - {summary['coverage_upper_bound']:.0%}",
        "",
        "## Volumetrie",
        "",
        f"- Lignes de developpement : {summary['counts']['rows']}",
        f"- Paiements observes : {summary['counts']['observed']}",
        f"- Censures exclues de la couverture : {summary['counts']['censored']}",
        f"- Methodes : {', '.join(summary['counts']['methods'])}",
        f"- Lignes test 2026 : {summary['counts']['test_rows']}",
        "",
        "## Calibration",
        "",
        "Les deltas sont ajustes sur les paiements observes du bloc selection "
        "(S1 + S2) par quantile conforme fini unilateral. Les bornes calibrees "
        "sont bornees par P50 pour garantir l'ordre P10 <= P50 <= P90.",
        "",
        _md_table(
            params.loc[
                params["is_selected"],
                ["method", "n_calibration", "delta_low", "delta_high", "raw_coverage"],
            ]
        ),
        "## Couverture sur calibration 2025",
        "",
        _md_table(cal_view),
        "## Couverture par horizon",
        "",
        _md_table(segment_view),
        "## Controles",
        "",
        _md_table(checks),
        "## Limites",
        "",
        "- La couverture est calculee uniquement sur les paiements observes ; les "
        "censures sont exclues, ce qui peut biaiser la couverture si la censure "
        "est informative.",
        "- La calibration est ajustee sur la selection et evaluee sur 2025 ; elle "
        "ne remplace pas une validation sur le test final 2026, qui reste gele.",
        "- Cox utilise les quantiles P10/P90 produits en T8 et P50 de T9 ; KM et "
        "RSF utilisent les predictions T9.",
        "- Les deltas signes peuvent reduire un intervalle trop large, sans "
        "descendre sous P50 ; aucune extrapolation n'est introduite.",
        "- Aucun modele final n'est selectionne en T10.",
        "",
    ]
    report_md = reports_dir / REPORT_MD
    report_md.write_text("\n".join(lines), encoding="utf-8")
    return report_md, report_json


def run(config: T10Config) -> dict[str, Any]:
    started = datetime.now(timezone.utc)
    run_id = uuid.uuid4().hex[:12]
    setup_logging(config.reports_dir, config.log_level)
    LOGGER.info("T10 demarrage run=%s version=%s", run_id, config.interval_version)

    config.t10_dir.mkdir(parents=True, exist_ok=True)
    config.figures_dir.mkdir(parents=True, exist_ok=True)

    frame = prepare_predictions(
        config.t9_predictions_csv_path,
        config.t8_predictions_csv_path,
        config.t9_fits_csv_path,
    )
    if frame["block"].eq("test").any():
        raise ValueError("T10: le test final 2026 est present dans les predictions")
    blocks = set(frame["block"].dropna().astype(str))
    if not {config.calibration_block, config.evaluation_block}.issubset(blocks):
        raise ValueError(f"T10: blocs attendus absents: {sorted(blocks)}")
    LOGGER.info(
        "T10 volumetrie rows=%s observed=%s censored=%s",
        len(frame),
        int(frame["event"].eq(1).sum()),
        int(frame["event"].eq(0).sum()),
    )

    selection = frame.loc[frame["block"].eq(config.calibration_block)].copy()
    calibrations: dict[str, IntervalCalibration] = {}
    stability_frames: list[pd.DataFrame] = []
    for method in INTERVAL_METHODS:
        spec = get_interval_spec(method)
        calibration = fit_interval_calibration(
            selection,
            spec,
            nominal_coverage=config.nominal_coverage,
            min_observations=config.min_calibration_observations,
            fit_scope="selection",
        )
        calibrations[method] = calibration
        for scope, mask in (
            ("S1", frame["fold_id"].eq("S1") & frame["block"].eq(config.calibration_block)),
            ("S2", frame["fold_id"].eq("S2") & frame["block"].eq(config.calibration_block)),
        ):
            subset = frame.loc[mask]
            # Une calibration par pli est un diagnostic de stabilité. Un pli
            # trop petit ne doit pas interrompre T10 : il est rapporté comme
            # indisponible et la calibration principale reste ajustée sur le
            # bloc de sélection complet.
            if int(subset["event"].eq(1).sum()) < config.min_calibration_observations:
                stability_frames.append(pd.DataFrame([{
                    "method": method,
                    "fit_scope": scope,
                    "n_calibration": int(subset["event"].eq(1).sum()),
                    "status": "INSUFFICIENT_SUPPORT",
                    "n_rows": int(len(subset)),
                }]))
                continue
            fold_calibration = fit_interval_calibration(
                subset, spec,
                nominal_coverage=config.nominal_coverage,
                min_observations=config.min_calibration_observations,
                fit_scope=scope,
            )
            row = fold_calibration.as_dict()
            row["status"] = "ESTIMATED"
            row["n_rows"] = int(len(subset))
            stability_frames.append(pd.DataFrame([row]))
        LOGGER.info(
            "T10 calibration %s n=%s delta_low=%.2f delta_high=%.2f",
            method,
            calibration.n_calibration,
            calibration.delta_low,
            calibration.delta_high,
        )
    stability = pd.concat(stability_frames, ignore_index=True) if stability_frames else pd.DataFrame()

    long = _build_long_predictions(frame, calibrations, config)
    partition_summary = summarize_intervals(
        long,
        ["method", "block", "fold_id", "partition_id", "evaluation_scope"],
        nominal_coverage=config.nominal_coverage,
    )
    segments = _build_segment_summary(long, config)
    parameters = _build_parameters_table(stability, calibrations, config)
    checks = _build_checks(
        frame,
        long,
        calibrations,
        parameters,
        partition_summary,
        config,
    )

    outputs: dict[str, Any] = {}
    outputs[PREDICTIONS_CSV] = _to_csv(long, config.t10_dir / PREDICTIONS_CSV)
    outputs[PARAMETERS_CSV] = _to_csv(parameters, config.t10_dir / PARAMETERS_CSV)
    outputs[PARTITION_CSV] = _to_csv(partition_summary, config.t10_dir / PARTITION_CSV)
    outputs[SEGMENT_CSV] = _to_csv(segments, config.t10_dir / SEGMENT_CSV)
    outputs[CHECKS_CSV] = _to_csv(checks, config.t10_dir / CHECKS_CSV)

    figures = []
    figures.extend(_plot_coverage(partition_summary, config, config.figures_dir))
    figures.extend(_plot_width(partition_summary, config, config.figures_dir))
    figures.extend(_plot_horizon(segments, config, config.figures_dir))

    cal_rows = partition_summary.loc[partition_summary["block"].eq(config.evaluation_block)]
    summary: dict[str, Any] = {
        "run_id": run_id,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "started_at": started.isoformat(),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "python_version": platform.python_version(),
        "platform": platform.platform(),
        "interval_version": config.interval_version,
        "nominal_coverage": config.nominal_coverage,
        "coverage_lower_bound": config.coverage_lower_bound,
        "coverage_upper_bound": config.coverage_upper_bound,
        "calibration_block": config.calibration_block,
        "evaluation_block": config.evaluation_block,
        "counts": {
            "rows": int(len(frame)),
            "observed": int(frame["event"].eq(1).sum()),
            "censored": int(frame["event"].eq(0).sum()),
            "methods": list(INTERVAL_METHODS),
            "test_rows": int(frame["block"].eq("test").sum()),
        },
        "inputs": {
            "t9_predictions": {
                "path": str(config.t9_predictions_csv_path),
                "sha256": _sha(config.t9_predictions_csv_path),
            },
            "t8_predictions": {
                "path": str(config.t8_predictions_csv_path),
                "sha256": _sha(config.t8_predictions_csv_path),
            },
            "t9_fits": {
                "path": str(config.t9_fits_csv_path),
                "sha256": _sha(config.t9_fits_csv_path),
            },
        },
        "calibration_parameters": [calibration.as_dict() for calibration in calibrations.values()],
        "coverage_calibration": cal_rows.loc[
            :,
            [
                "method",
                "n_intervals",
                "raw_coverage",
                "cal_coverage",
                "raw_width_median",
                "cal_width_median",
                "delta_low",
                "delta_high",
            ],
        ].to_dict(orient="records"),
        "coverage_by_partition": partition_summary.to_dict(orient="records"),
        "coverage_by_segment": segments.to_dict(orient="records"),
        "checks": checks.to_dict(orient="records"),
        "failed_checks": int(checks["status"].eq("FAIL").sum()),
        "outputs": outputs,
        "figures": [str(path) for path in figures],
    }
    summary["finished_at"] = datetime.now(timezone.utc).isoformat()
    summary_path = config.t10_dir / SUMMARY_JSON
    summary_path.write_text(
        json.dumps(_jsonable(summary), indent=2, ensure_ascii=False), encoding="utf-8"
    )
    outputs[SUMMARY_JSON] = {
        "file": str(summary_path),
        "rows": 1,
        "bytes": summary_path.stat().st_size,
    }
    summary["outputs"] = outputs
    report_md, report_json = _write_report(
        summary, parameters, partition_summary, segments, checks, config.reports_dir
    )
    LOGGER.info("T10 rapport %s", report_md)
    LOGGER.info("T10 rapport JSON %s", report_json)
    LOGGER.info("T10 terminee failed_checks=%s", summary["failed_checks"])
    return summary


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--t9-predictions",
        type=Path,
        default=DEFAULT_T10_CONFIG.t9_predictions_csv_path,
    )
    parser.add_argument(
        "--t8-predictions",
        type=Path,
        default=DEFAULT_T10_CONFIG.t8_predictions_csv_path,
    )
    parser.add_argument(
        "--t9-fits",
        type=Path,
        default=DEFAULT_T10_CONFIG.t9_fits_csv_path,
    )
    parser.add_argument("--t10-dir", type=Path, default=DEFAULT_T10_CONFIG.t10_dir)
    parser.add_argument("--reports-dir", type=Path, default=DEFAULT_T10_CONFIG.reports_dir)
    parser.add_argument("--figures-dir", type=Path, default=DEFAULT_T10_CONFIG.figures_dir)
    parser.add_argument("--interval-version", default=DEFAULT_T10_CONFIG.interval_version)
    parser.add_argument("--log-level", default=DEFAULT_T10_CONFIG.log_level)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    try:
        config = T10Config(
            t9_predictions_csv_path=args.t9_predictions,
            t8_predictions_csv_path=args.t8_predictions,
            t9_fits_csv_path=args.t9_fits,
            t10_dir=args.t10_dir,
            reports_dir=args.reports_dir,
            figures_dir=args.figures_dir,
            interval_version=args.interval_version,
            log_level=args.log_level,
        )
    except ConfigError as exc:
        LOGGER.error("Configuration T10 invalide: %s", exc)
        return 2
    summary = run(config)
    return 0 if summary["failed_checks"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())




