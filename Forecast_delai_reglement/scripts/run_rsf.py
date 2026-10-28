#!/usr/bin/env python
"""T9 - Random Survival Forest challenger, developpement uniquement.

References :
- Specification etape T9 : challenger RSF a complexite bornee, hors production
  par defaut, sans balayage du test final ;
- guide J3 : le modele complexe ne doit pas remplacer les references simples
  sans gain demontre ;
- D-T5-04 : le test final 2026 reste gele.

Ce script :
- lit le jeu T6 par partition et retient les lignes modelisables ;
- ajuste un RSF local contraint sur chaque train de developpement S1, S2 et
  calibration, avec les hyperparametres fixes de T9Config ;
- produit diagnostics, importances, predictions et quantiles ;
- compare RSF, Kaplan-Meier, B1, B3 et la reference Cox T8 sur les memes lignes ;
- exclut le test final 2026 de tout ajustement et de tout score.

Aucun modele final n'est selectionne ou publie en T9.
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
from typing import Any, Mapping, Sequence

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import numpy as np
import pandas as pd

from opencell_payment import __version__ as package_version
from opencell_payment.baselines import (
    BASELINE_B1,
    BASELINE_B3,
    fit_median_baselines,
    predict_median_delay,
)
from opencell_payment.config import (
    DEFAULT_T9_CONFIG,
    T9_FORBIDDEN_FEATURES,
    ConfigError,
    T9Config,
)
from opencell_payment.io import sha256_file
from opencell_payment.metrics import delay_metrics, relative_mae_gain
from opencell_payment.rsf import (
    RSF_METHOD,
    RSF_NO_TREES,
    RSFFeatureSpec,
    fit_rsf,
)
from opencell_payment.survival_models import (
    QUANTILE_ESTIMATED,
    QUANTILE_NOT_REACHED,
    fit_hierarchical_km,
    predict_km_quantiles,
)

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.rsf_t9")

FITS_CSV = "t9_rsf_fits.csv"
TREES_CSV = "t9_rsf_trees.csv"
IMPORTANCE_CSV = "t9_rsf_importance.csv"
PREDICTIONS_CSV = "t9_rsf_predictions_dev.csv"
SCORES_CSV = "t9_rsf_scores_dev.csv"
CHECKS_CSV = "t9_rsf_checks.csv"
SUMMARY_JSON = "t9_summary.json"
REPORT_MD = "t9_rsf_report.md"
REPORT_JSON = "t9_rsf_report.json"
LOG_FILENAME = "t9_rsf_run.log"

REQUIRED_COLUMNS: tuple[str, ...] = (
    "partition_id",
    "block",
    "fold_id",
    "role",
    "cutoff_date",
    "canonical_invoice_id",
    "Source",
    "invoice_date",
    "duration_days",
    "event",
    "model_eligible",
    "client_id",
    "revenue_category",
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


def _read_dataset(path: Path) -> pd.DataFrame:
    if not path.exists():
        raise FileNotFoundError(f"T9: jeu T6 introuvable {path}")
    frame = pd.read_csv(path, dtype="string", low_memory=False)
    missing = sorted(set(REQUIRED_COLUMNS) - set(frame.columns))
    if missing:
        raise ValueError(f"T9: colonnes absentes {missing}")
    return frame


def _as_bool(series: pd.Series) -> pd.Series:
    return series.astype("string").str.strip().str.lower().isin({"true", "1", "yes"})


def prepare_dataset(frame: pd.DataFrame) -> pd.DataFrame:
    work = frame.copy()
    for column in ("invoice_date", "cutoff_date", "start_date", "end_date"):
        if column in work.columns:
            work[column] = pd.to_datetime(work[column], errors="coerce")
    work["event"] = pd.to_numeric(work["event"], errors="coerce")
    work["duration_days"] = pd.to_numeric(work["duration_days"], errors="coerce")
    work["eligible_bool"] = _as_bool(work["model_eligible"])
    return work


def _check_row(check_id: str, status: bool, detail: str) -> dict[str, object]:
    return {"check_id": check_id, "status": "PASS" if status else "FAIL", "detail": detail}


def _partition_rows(dataset: pd.DataFrame, config: T9Config) -> pd.DataFrame:
    return (
        dataset.loc[
            dataset["role"].eq("train")
            & dataset["block"].isin(config.development_blocks)
            & dataset["eligible_bool"],
            ["partition_id", "block", "fold_id", "cutoff_date"],
        ]
        .drop_duplicates()
        .sort_values(["block", "fold_id"], kind="mergesort")
        .reset_index(drop=True)
    )


def _load_cox_reference(
    path: Path,
    evaluation: pd.DataFrame,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Joint la reference Cox T8 sur les memes factures, si disponible."""
    metadata: dict[str, Any] = {
        "available": False,
        "path": str(path),
        "sha256": _sha(path),
        "n_matched": 0,
        "reason": "",
    }
    if not path.exists():
        metadata["reason"] = "fichier T8 absent"
        return evaluation, metadata
    reference = pd.read_csv(path, low_memory=False)
    required = {"eval_partition_id", "canonical_invoice_id", "cox_P50"}
    missing = sorted(required - set(reference.columns))
    if missing:
        metadata["reason"] = f"colonnes T8 absentes {missing}"
        return evaluation, metadata
    columns = [
        "eval_partition_id",
        "canonical_invoice_id",
        "cox_P50",
        "cox_P50_status",
        "cox_P50_method",
    ]
    available = [column for column in columns if column in reference.columns]
    subset = reference.loc[:, available].drop_duplicates(
        ["eval_partition_id", "canonical_invoice_id"]
    )
    keys = evaluation[["partition_id", "canonical_invoice_id"]].copy()
    keys = keys.rename(columns={"partition_id": "eval_partition_id"})
    merged = keys.merge(
        subset,
        on=["eval_partition_id", "canonical_invoice_id"],
        how="left",
        validate="one_to_one",
    )
    for column in ("cox_P50", "cox_P50_status", "cox_P50_method"):
        if column not in merged.columns:
            merged[column] = None
    metadata["available"] = True
    metadata["n_matched"] = int(merged["cox_P50"].notna().sum())
    return evaluation.assign(
        cox_P50=merged["cox_P50"].to_numpy(),
        cox_P50_status=merged["cox_P50_status"].to_numpy(),
        cox_P50_method=merged["cox_P50_method"].to_numpy(),
    ), metadata


def _score_partition(
    predictions: pd.DataFrame,
    *,
    partition_id: str,
    block: str,
    fold_id: str,
    role: str,
) -> list[dict[str, object]]:
    actual = pd.to_numeric(predictions["duration_days"], errors="coerce")
    event = pd.to_numeric(predictions["event"], errors="coerce")
    observed = event.eq(1) & actual.notna()
    methods = {
        "RSF_P50": "rsf_P50",
        "KM_P50": "km_P50",
        "B1_GLOBAL_MEDIAN": "B1_delay",
        "B3_CLIENT_MEDIAN": "B3_delay",
    }
    if "cox_P50" in predictions.columns:
        methods["COX_P50"] = "cox_P50"
    km_reference = pd.to_numeric(predictions["km_P50"], errors="coerce")
    b3_reference = pd.to_numeric(predictions["B3_delay"], errors="coerce")
    cox_reference = (
        pd.to_numeric(predictions["cox_P50"], errors="coerce")
        if "cox_P50" in predictions.columns
        else None
    )
    rows: list[dict[str, object]] = []
    observed_actual = actual.loc[observed]
    for method, column in methods.items():
        predicted = pd.to_numeric(predictions[column], errors="coerce")
        observed_predicted = predicted.loc[observed]
        metrics = delay_metrics(observed_actual, observed_predicted)
        gain_b3 = relative_mae_gain(
            observed_actual, observed_predicted, b3_reference.loc[observed]
        )
        gain_km = relative_mae_gain(
            observed_actual, observed_predicted, km_reference.loc[observed]
        )
        gain_cox = (
            relative_mae_gain(
                observed_actual, observed_predicted, cox_reference.loc[observed]
            )
            if cox_reference is not None
            else {"gain": float("nan"), "n": 0.0}
        )
        row: dict[str, object] = {
            "partition_id": partition_id,
            "block": block,
            "fold_id": fold_id,
            "role": role,
            "method": method,
            "population": "development_eval_observed",
            "n_rows": int(len(predictions)),
            "n_observed": int(observed.sum()),
            "coverage_all": float(predicted.notna().mean()),
            "coverage_observed": (
                float(predicted.loc[observed].notna().mean())
                if observed.any()
                else float("nan")
            ),
            "n_available_observed": int((predicted.notna() & observed).sum()),
            "n_negative_delay": int(observed_predicted.lt(0).sum()),
            "mae_gain_vs_B3": gain_b3["gain"],
            "n_gain_vs_B3": int(gain_b3["n"]),
            "mae_gain_vs_KM": gain_km["gain"],
            "n_gain_vs_KM": int(gain_km["n"]),
            "mae_gain_vs_COX": gain_cox["gain"],
            "n_gain_vs_COX": int(gain_cox["n"]),
        }
        for key, value in metrics.items():
            row[key] = value
        row["n_evaluated"] = metrics.get("n")
        rows.append(row)
    return rows


def _build_checks(
    dataset: pd.DataFrame,
    eligible: pd.DataFrame,
    train_used: pd.DataFrame,
    predictions: pd.DataFrame,
    fits: pd.DataFrame,
    trees: pd.DataFrame,
    scores: pd.DataFrame,
    design_groups: set[str],
    design_features: set[str],
    config: T9Config,
) -> pd.DataFrame:
    checks: list[dict[str, object]] = []

    bad_targets = eligible.loc[
        eligible["duration_days"].isna()
        | eligible["duration_days"].lt(0)
        | ~eligible["event"].isin([0, 1])
    ]
    checks.append(
        _check_row(
            "T9-01",
            bad_targets.empty,
            f"cibles eligibles invalides: {len(bad_targets)}",
        )
    )

    forecast_rows = int(eligible["Source"].astype("string").eq("Forecast").sum())
    checks.append(
        _check_row(
            "T9-02", forecast_rows == 0, f"lignes Forecast dans le RSF: {forecast_rows}"
        )
    )

    requested = int(fits["n_trees_requested"].fillna(0).sum())
    built = int(fits["n_trees_built"].fillna(0).sum())
    checks.append(
        _check_row(
            "T9-03",
            requested > 0 and requested == built and len(trees) == built,
            f"arbres construits: {built}/{requested}; lignes de diagnostic: {len(trees)}",
        )
    )

    train_censored = int(train_used["event"].eq(0).sum())
    fit_censored = int(fits["n_censored"].fillna(0).sum())
    checks.append(
        _check_row(
            "T9-04",
            train_censored == fit_censored,
            f"censures du train conservees: {train_censored} (ajustements: {fit_censored})",
        )
    )

    forbidden_blocks = {"test"}
    prediction_blocks = set(predictions["block"].dropna().astype(str))
    score_blocks = set(scores["block"].dropna().astype(str))
    checks.append(
        _check_row(
            "T9-05",
            not (prediction_blocks & forbidden_blocks)
            and not (score_blocks & forbidden_blocks),
            f"blocs de prediction: {sorted(prediction_blocks)}; blocs de score: {sorted(score_blocks)}",
        )
    )

    available = predictions.loc[
        predictions[["rsf_P10", "rsf_P50", "rsf_P90"]].notna().all(axis=1)
    ]
    monotonic_violations = 0
    if not available.empty:
        monotonic_violations = int(
            (
                available["rsf_P10"].gt(available["rsf_P50"])
                | available["rsf_P50"].gt(available["rsf_P90"])
            ).sum()
        )
    checks.append(
        _check_row(
            "T9-06",
            monotonic_violations == 0,
            f"violations P10 <= P50 <= P90: {monotonic_violations}",
        )
    )

    non_estimated = predictions.loc[
        ~predictions["rsf_P50_status"].isin([QUANTILE_ESTIMATED])
    ]
    non_estimated_values = non_estimated.loc[non_estimated["rsf_P50"].notna()]
    checks.append(
        _check_row(
            "T9-07",
            non_estimated_values.empty,
            f"valeurs P50 presentes sans statut estime: {len(non_estimated_values)}",
        )
    )

    forbidden = sorted(
        (design_groups | design_features) & set(T9_FORBIDDEN_FEATURES)
    )
    checks.append(
        _check_row(
            "T9-08",
            not forbidden,
            f"features interdites dans la conception: {forbidden}",
        )
    )

    test_rows = int(dataset["block"].astype("string").eq("test").sum())
    checks.append(
        _check_row(
            "T9-09",
            test_rows >= 0
            and not predictions["block"].astype("string").eq("test").any()
            and not scores["block"].astype("string").eq("test").any(),
            f"lignes test T6={test_rows}, utilisees en prediction/score=0",
        )
    )

    min_events_ok = (fits["n_events"].fillna(0) >= config.min_train_events).all()
    checks.append(
        _check_row(
            "T9-10",
            bool(min_events_ok),
            f"support minimum ({config.min_train_events} evenements) respecte: {bool(min_events_ok)}",
        )
    )

    method_is_rsf = predictions.loc[
        predictions["rsf_P50"].notna()
        & predictions["rsf_P50_method"].ne(RSF_METHOD)
    ]
    checks.append(
        _check_row(
            "T9-11",
            method_is_rsf.empty,
            f"methodes RSF incoherentes: {len(method_is_rsf)}",
        )
    )

    support = pd.to_numeric(predictions["rsf_max_support_days"], errors="coerce")
    extrapolated = predictions.loc[
        predictions[["rsf_P10", "rsf_P50", "rsf_P90"]]
        .apply(pd.to_numeric, errors="coerce")
        .gt(support + 1e-9, axis=0)
        .any(axis=1)
    ]
    checks.append(
        _check_row(
            "T9-12",
            extrapolated.empty,
            f"quantiles au-dela du support observe: {len(extrapolated)}",
        )
    )

    duplicate_predictions = int(
        predictions.duplicated(["eval_partition_id", "canonical_invoice_id"]).sum()
    )
    checks.append(
        _check_row(
            "T9-13",
            duplicate_predictions == 0,
            f"predictions dupliquees par evenement/partition: {duplicate_predictions}",
        )
    )
    return pd.DataFrame(checks, columns=["check_id", "status", "detail"])


def _save_figures(
    scores: pd.DataFrame,
    importance: pd.DataFrame,
    predictions: pd.DataFrame,
    figures_dir: Path,
) -> dict[str, dict[str, Any]]:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    figures_dir.mkdir(parents=True, exist_ok=True)
    outputs: dict[str, dict[str, Any]] = {}

    if not scores.empty:
        view = scores.loc[scores["n_evaluated"].fillna(0).gt(0)]
        if not view.empty:
            pivot = view.pivot_table(
                index="partition_id", columns="method", values="mae_days", aggfunc="mean"
            )
            fig, ax = plt.subplots(figsize=(9, 5))
            pivot.plot(kind="bar", ax=ax)
            ax.set_title("MAE de developpement par methode")
            ax.set_xlabel("Partition evaluee")
            ax.set_ylabel("MAE (jours)")
            ax.grid(axis="y", alpha=0.25)
            ax.legend(fontsize=8)
            fig.tight_layout()
            path = figures_dir / "t9_rsf_scores.png"
            fig.savefig(path, dpi=140)
            plt.close(fig)
            outputs["scores"] = {"file": str(path), "bytes": path.stat().st_size}

    if not importance.empty:
        view = importance.head(15).sort_values("n_splits", kind="mergesort")
        fig, ax = plt.subplots(figsize=(9, 6))
        ax.barh(view["feature_group"], view["n_splits"], color="#70ad47")
        ax.set_title("RSF - variables les plus utilisees pour les coupures")
        ax.set_xlabel("Nombre de coupures (toutes forets de developpement)")
        ax.grid(axis="x", alpha=0.25)
        fig.tight_layout()
        path = figures_dir / "t9_rsf_importance.png"
        fig.savefig(path, dpi=140)
        plt.close(fig)
        outputs["importance"] = {"file": str(path), "bytes": path.stat().st_size}

    observed = predictions.loc[
        predictions["event"].eq(1) & predictions["rsf_P50"].notna()
    ]
    if not observed.empty:
        fig, ax = plt.subplots(figsize=(6, 6))
        ax.scatter(
            observed["duration_days"],
            observed["rsf_P50"],
            alpha=0.55,
            s=18,
            color="#70ad47",
        )
        maximum = float(
            max(observed["duration_days"].max(), observed["rsf_P50"].max())
        )
        ax.plot([0, maximum], [0, maximum], linestyle="--", color="grey", linewidth=1)
        ax.set_title("RSF P50 vs delai observe - developpement")
        ax.set_xlabel("Delai observe (jours)")
        ax.set_ylabel("P50 predit (jours)")
        ax.grid(alpha=0.25)
        fig.tight_layout()
        path = figures_dir / "t9_rsf_p50_vs_actual.png"
        fig.savefig(path, dpi=140)
        plt.close(fig)
        outputs["p50_vs_actual"] = {"file": str(path), "bytes": path.stat().st_size}
    return outputs


def run(config: T9Config) -> dict[str, Any]:
    started = time.perf_counter()
    run_id = uuid.uuid4().hex[:12]
    generated_at = datetime.now(timezone.utc)
    LOGGER.info("T9 run %s | version=%s", run_id, config.rsf_version)

    dataset = prepare_dataset(_read_dataset(config.t6_dataset_csv_path))
    eligible = dataset.loc[dataset["eligible_bool"]].copy()
    if eligible.empty:
        raise ValueError("T9: aucune ligne eligible au modele")
    LOGGER.info(
        "Entrees T6: %d lignes, %d eligibles, %d test exclues",
        len(dataset),
        len(eligible),
        int(dataset["block"].astype("string").eq("test").sum()),
    )

    partitions = _partition_rows(dataset, config)
    if partitions.empty:
        raise ValueError("T9: aucune partition de developpement")

    spec = RSFFeatureSpec(
        numeric_columns=config.numeric_features,
        categorical_columns=config.categorical_features,
        min_category_count=config.min_category_count,
        forbidden_columns=T9_FORBIDDEN_FEATURES,
    )
    fit_rows: list[dict[str, object]] = []
    tree_frames: list[pd.DataFrame] = []
    importance_frames: list[pd.DataFrame] = []
    prediction_frames: list[pd.DataFrame] = []
    score_rows: list[dict[str, object]] = []
    design_groups: set[str] = set()
    design_features: set[str] = set()
    cox_metadata: list[dict[str, Any]] = []

    for _, partition in partitions.iterrows():
        partition_id = str(partition["partition_id"])
        block = str(partition["block"])
        fold_id = str(partition["fold_id"])
        train = eligible.loc[eligible["partition_id"].eq(partition_id)].copy()
        if train.empty:
            continue
        n_events = int(train["event"].eq(1).sum())
        if n_events < config.min_train_events:
            raise ValueError(
                f"T9: support insuffisant dans {partition_id}: {n_events} evenements "
                f"< {config.min_train_events}"
            )
        fit_cutoff = pd.Timestamp(train["cutoff_date"].iloc[0])
        LOGGER.info(
            "Ajustement RSF %s: %d lignes, %d evenements, %d censures",
            partition_id,
            len(train),
            n_events,
            int(train["event"].eq(0).sum()),
        )
        fit = fit_rsf(
            train,
            feature_spec=spec,
            n_trees=config.n_trees,
            max_depth=config.max_depth,
            min_leaf=config.min_leaf,
            min_node_events=config.min_node_events,
            max_features=config.max_features,
            n_split_points=config.n_split_points,
            random_seed=config.random_seed,
            fit_partition_id=partition_id,
            fit_cutoff=fit_cutoff,
        )
        design_groups.update(fit.design.group_names)
        design_features.update(fit.design.feature_names)

        summary_row = fit.summary()
        summary_row.update(
            {
                "block": block,
                "fold_id": fold_id,
                "rsf_version": config.rsf_version,
            }
        )
        fit_rows.append(summary_row)

        tree_frame = fit.tree_frame()
        tree_frame.insert(0, "fit_partition_id", partition_id)
        tree_frame.insert(1, "block", block)
        tree_frame.insert(2, "fold_id", fold_id)
        tree_frame["rsf_version"] = config.rsf_version
        tree_frames.append(tree_frame)

        importance = fit.importance_frame()
        importance.insert(0, "fit_partition_id", partition_id)
        importance.insert(1, "block", block)
        importance.insert(2, "fold_id", fold_id)
        importance["rsf_version"] = config.rsf_version
        importance_frames.append(importance)

        km_predictor = fit_hierarchical_km(
            train,
            quantiles=config.quantiles,
            confidence_level=0.95,
            fit_partition_id=partition_id,
            fit_cutoff=fit_cutoff,
        )
        baseline_model = fit_median_baselines(train, fitted_cutoff=fit_cutoff)

        evaluation_partitions = (
            eligible.loc[
                eligible["block"].eq(block)
                & eligible["fold_id"].eq(fold_id)
                & ~eligible["role"].eq("train")
                & eligible["block"].isin(config.development_blocks),
                "partition_id",
            ]
            .dropna()
            .unique()
            .tolist()
        )
        for evaluation_partition_id in sorted(str(value) for value in evaluation_partitions):
            evaluation = eligible.loc[
                eligible["partition_id"].eq(evaluation_partition_id)
            ].copy()
            if evaluation.empty:
                continue
            rsf_predictions = fit.predict_quantiles(
                evaluation, quantiles=config.quantiles
            )
            km_predictions = predict_km_quantiles(evaluation, km_predictor)
            for column in (
                "km_P10",
                "km_P50",
                "km_P90",
                "km_P10_date",
                "km_P50_date",
                "km_P90_date",
                "km_P10_status",
                "km_P50_status",
                "km_P90_status",
                "km_P50_source",
                "km_P50_method",
            ):
                rsf_predictions[column] = km_predictions[column]

            b1_delay, _ = predict_median_delay(evaluation, baseline_model, BASELINE_B1)
            b3_delay, b3_level = predict_median_delay(
                evaluation, baseline_model, BASELINE_B3
            )
            rsf_predictions["B1_delay"] = b1_delay.to_numpy()
            rsf_predictions["B3_delay"] = b3_delay.to_numpy()
            rsf_predictions["B3_fallback"] = b3_level.to_numpy()
            rsf_predictions, cox_info = _load_cox_reference(
                config.t8_predictions_csv_path, rsf_predictions
            )
            cox_info.update(
                {
                    "fit_partition_id": partition_id,
                    "eval_partition_id": evaluation_partition_id,
                }
            )
            cox_metadata.append(cox_info)
            rsf_predictions["fit_partition_id"] = partition_id
            rsf_predictions["eval_partition_id"] = evaluation_partition_id
            rsf_predictions["rsf_version"] = config.rsf_version
            prediction_frames.append(rsf_predictions)

            role = str(evaluation["role"].iloc[0])
            score_rows.extend(
                _score_partition(
                    rsf_predictions,
                    partition_id=evaluation_partition_id,
                    block=block,
                    fold_id=fold_id,
                    role=role,
                )
            )

    if not prediction_frames:
        raise ValueError("T9: aucune prediction de developpement produite")

    fits = pd.DataFrame(fit_rows)
    trees = pd.concat(tree_frames, ignore_index=True)
    importance = pd.concat(importance_frames, ignore_index=True)
    predictions = pd.concat(prediction_frames, ignore_index=True)
    scores = pd.DataFrame(score_rows).sort_values(
        ["block", "fold_id", "partition_id", "method"], kind="mergesort"
    ).reset_index(drop=True)

    train_used = eligible.loc[
        eligible["role"].eq("train")
        & eligible["block"].isin(config.development_blocks)
    ]
    checks = _build_checks(
        dataset,
        eligible,
        train_used,
        predictions,
        fits,
        trees,
        scores,
        design_groups,
        design_features,
        config,
    )
    failed_checks = int(checks["status"].eq("FAIL").sum())

    config.t9_dir.mkdir(parents=True, exist_ok=True)
    config.reports_dir.mkdir(parents=True, exist_ok=True)
    outputs = {
        "fits": _to_csv(fits, config.t9_dir / FITS_CSV),
        "trees": _to_csv(trees, config.t9_dir / TREES_CSV),
        "importance": _to_csv(importance, config.t9_dir / IMPORTANCE_CSV),
        "predictions": _to_csv(predictions, config.t9_dir / PREDICTIONS_CSV),
        "scores": _to_csv(scores, config.t9_dir / SCORES_CSV),
        "checks": _to_csv(checks, config.t9_dir / CHECKS_CSV),
    }
    outputs["figures"] = _save_figures(
        scores, importance, predictions, config.figures_dir
    )

    rsf_status = predictions["rsf_P50_status"].astype("string").value_counts()
    observed_dev = int(
        (predictions["event"].eq(1) & predictions["duration_days"].notna()).sum()
    )
    observed_predictions = predictions.loc[
        predictions["event"].eq(1) & predictions["duration_days"].notna()
    ]
    score_summary_rows: list[dict[str, object]] = []
    method_columns = [
        ("B1_GLOBAL_MEDIAN", "B1_delay"),
        ("B3_CLIENT_MEDIAN", "B3_delay"),
        ("RSF_P50", "rsf_P50"),
        ("KM_P50", "km_P50"),
    ]
    if "cox_P50" in observed_predictions.columns:
        method_columns.append(("COX_P50", "cox_P50"))
    for method, column in method_columns:
        predicted = pd.to_numeric(observed_predictions[column], errors="coerce")
        metrics = delay_metrics(observed_predictions["duration_days"], predicted)
        metrics["method"] = method
        metrics["n_evaluated"] = metrics.pop("n")
        metrics["coverage_observed"] = float(predicted.notna().mean())
        score_summary_rows.append(metrics)
    score_summary = pd.DataFrame(score_summary_rows)

    cox_available = bool(cox_metadata and any(info["available"] for info in cox_metadata))
    cox_matched = int(sum(int(info.get("n_matched", 0)) for info in cox_metadata))
    summary = {
        "run_id": run_id,
        "generated_at": generated_at.isoformat(),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "rsf_version": config.rsf_version,
        "modeling_performed": True,
        "final_model_selected": False,
        "test_final_evaluated": False,
        "data_ready": False,
        "counts": {
            "dataset_rows": int(len(dataset)),
            "eligible_rows": int(len(eligible)),
            "train_rows": int(len(train_used)),
            "train_events": int(train_used["event"].eq(1).sum()),
            "train_censored": int(train_used["event"].eq(0).sum()),
            "dev_eval_rows": int(len(predictions)),
            "dev_eval_observed": observed_dev,
            "test_rows_excluded": int(dataset["block"].astype("string").eq("test").sum()),
            "fit_partitions": int(len(partitions)),
            "eval_partitions": int(predictions["eval_partition_id"].nunique()),
            "n_features": int(len(design_features)),
            "n_groups": int(len(design_groups)),
            "n_trees_requested": int(fits["n_trees_requested"].fillna(0).sum()),
            "n_trees_built": int(fits["n_trees_built"].fillna(0).sum()),
            "rsf_p50_estimated": int(rsf_status.get(QUANTILE_ESTIMATED, 0)),
            "rsf_p50_unavailable": int(
                rsf_status.get(QUANTILE_NOT_REACHED, 0)
                + rsf_status.get(RSF_NO_TREES, 0)
            ),
            "cox_reference_rows_matched": cox_matched,
            "failed_checks": failed_checks,
        },
        "thresholds": {
            "n_trees": config.n_trees,
            "max_depth": config.max_depth,
            "min_leaf": config.min_leaf,
            "min_node_events": config.min_node_events,
            "max_features": config.max_features,
            "n_split_points": config.n_split_points,
            "min_category_count": config.min_category_count,
            "min_train_events": config.min_train_events,
            "random_seed": config.random_seed,
            "quantiles": list(config.quantiles),
        },
        "numeric_features": list(config.numeric_features),
        "categorical_features": list(config.categorical_features),
        "excluded_features": {
            "client_id": "resume par l'historique client ; KM reste l'estimateur client",
            "revenue_sub_category": "tres incomplet (~52% de valeurs nulles en T6)",
            "code_prefix": "parcolineaire avec revenue_category sur les trains T8",
            "forbidden": sorted(T9_FORBIDDEN_FEATURES),
        },
        "cox_reference": {
            "available": cox_available,
            "path": str(config.t8_predictions_csv_path),
            "sha256": _sha(config.t8_predictions_csv_path),
            "rows_matched": cox_matched,
            "details": cox_metadata,
        },
        "rsf_p50_status_counts": {
            str(key): int(value) for key, value in rsf_status.items()
        },
        "score_summary": score_summary.to_dict("records"),
        "checks": checks.to_dict("records"),
        "inputs": {
            "t6_dataset_csv": str(config.t6_dataset_csv_path),
            "t6_dataset_sha256": _sha(config.t6_dataset_csv_path),
        },
        "outputs": outputs,
        "runtime_seconds": round(time.perf_counter() - started, 1),
        "environment": {
            "python": platform.python_version(),
            "pandas": pd.__version__,
            "numpy": np.__version__,
            "platform": platform.platform(),
        },
    }

    report_json = config.reports_dir / REPORT_JSON
    summary_json = config.t9_dir / SUMMARY_JSON
    for path in (report_json, summary_json):
        path.write_text(
            json.dumps(_jsonable(summary), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    score_view = scores.loc[
        :,
        [
            column
            for column in (
                "partition_id",
                "block",
                "method",
                "n_observed",
                "n_evaluated",
                "coverage_observed",
                "mae_days",
                "medae_days",
                "bias_days",
                "share_within_15_days",
                "mae_gain_vs_B3",
                "mae_gain_vs_KM",
                "mae_gain_vs_COX",
            )
            if column in scores.columns
        ],
    ]
    fit_view = fits.loc[
        :,
        [
            column
            for column in (
                "fit_partition_id",
                "n_observations",
                "n_events",
                "n_censored",
                "n_trees_built",
                "n_features",
                "n_groups",
                "mean_tree_depth",
                "mean_tree_leaves",
                "max_support_days",
                "fit_seconds",
            )
            if column in fits.columns
        ],
    ]
    importance_view = (
        importance.groupby("feature_group", as_index=False)
        .agg(n_splits=("n_splits", "sum"))
        .sort_values("n_splits", ascending=False, kind="mergesort")
        .head(10)
    )
    markdown = "\n".join(
        [
            "# T9 - Random Survival Forest challenger",
            "",
            f"- Run : `{run_id}`",
            f"- Version : `{config.rsf_version}`",
            f"- Date : {generated_at.isoformat()}",
            f"- Duree : {summary['runtime_seconds']} s",
            "",
            "## Volumetrie",
            "",
            f"- Lignes T6 lues : **{len(dataset):,}**",
            f"- Lignes eligibles : **{len(eligible):,}**",
            f"- Lignes de train developpement : **{len(train_used):,}**",
            f"- Paiements observes (train) : **{summary['counts']['train_events']:,}**",
            f"- Censures conservees (train) : **{summary['counts']['train_censored']:,}**",
            f"- Lignes evaluees en developpement : **{len(predictions):,}**",
            f"- Paiements observes en developpement : **{observed_dev:,}**",
            f"- Lignes test 2026 exclues : **{summary['counts']['test_rows_excluded']:,}**",
            f"- Arbres construits : **{summary['counts']['n_trees_built']:,}**",
            f"- Features de conception : **{summary['counts']['n_features']:,}** "
            f"({summary['counts']['n_groups']} groupes)",
            "",
            "## Ajustements",
            "",
            _md_table(fit_view),
            "## Variables les plus utilisees",
            "",
            "Les importances sont des **comptages de coupures**, pas des effets",
            "causaux ni des hazard ratios. Elles servent uniquement a verifier que",
            "la foret n'utilise pas de champ interdit.",
            "",
            _md_table(importance_view),
            "## Scores de developpement",
            "",
            "Le test final 2026 n'est ni predit ni score ici. Les scores portent sur",
            "les validations de selection et la calibration. La reference Cox est",
            "jointe depuis les sorties T8 lorsqu'elles existent.",
            "",
            _md_table(score_view),
            "## Controles",
            "",
            f"- Echecs : **{failed_checks}**",
            "",
            _md_table(checks),
            "## Limites",
            "",
            "- Le RSF est un **challenger local** : il ne remplace ni Kaplan-Meier ni",
            "  les medianes et ne fait l'objet d'aucune selection finale en T9.",
            "- Les hyperparametres sont fixes a priori (50 arbres, profondeur 9,",
            "  feuilles de 20 observations) ; aucune grille n'est optimisee sur les",
            "  validations ni sur le test.",
            "- Les quantiles proviennent de la survie moyenne de l'ensemble ; ils",
            "  restent conditionnels au support observe et ne sont pas extrapoles.",
            "- L'importance par comptage de coupures est descriptive et biaisee vers",
            "  les variables a forte cardinalite ; elle ne prouve pas un effet.",
            "- L'as-of reste reconstruit depuis `Date paid` (OD-10) : un paiement",
            "  enregistre avec retard peut apparaitre plus tot qu'il n'etait connu.",
            "- Le test 2026 a deja ete observe par le holdout exploratoire T4 ; il",
            "  reste gele pour la selection et la calibration.",
            "- Aucun modele n'est publie ni active en T9 ; T11/T12 trancheront.",
            "",
        ]
    )
    report_md = config.reports_dir / REPORT_MD
    report_md.write_text(markdown, encoding="utf-8")
    outputs["report_md"] = {"file": str(report_md), "bytes": report_md.stat().st_size}
    outputs["report_json"] = {
        "file": str(report_json),
        "bytes": report_json.stat().st_size,
    }
    summary_json.write_text(
        json.dumps(_jsonable(summary), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    LOGGER.info(
        "T9 termine: %d forets, %d predictions, %d echec(s), %s",
        len(fits),
        len(predictions),
        failed_checks,
        "PASS" if failed_checks == 0 else "FAIL",
    )
    return summary


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="T9 - Random Survival Forest challenger")
    parser.add_argument(
        "--t6-dataset-csv",
        type=Path,
        default=DEFAULT_T9_CONFIG.t6_dataset_csv_path,
    )
    parser.add_argument(
        "--t8-predictions-csv",
        type=Path,
        default=DEFAULT_T9_CONFIG.t8_predictions_csv_path,
    )
    parser.add_argument("--t9-dir", type=Path, default=DEFAULT_T9_CONFIG.t9_dir)
    parser.add_argument("--reports-dir", type=Path, default=DEFAULT_T9_CONFIG.reports_dir)
    parser.add_argument("--figures-dir", type=Path, default=DEFAULT_T9_CONFIG.figures_dir)
    parser.add_argument("--rsf-version", default=DEFAULT_T9_CONFIG.rsf_version)
    parser.add_argument("--log-level", default=DEFAULT_T9_CONFIG.log_level)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        config = T9Config(
            t6_dataset_csv_path=args.t6_dataset_csv,
            t8_predictions_csv_path=args.t8_predictions_csv,
            t9_dir=args.t9_dir,
            reports_dir=args.reports_dir,
            figures_dir=args.figures_dir,
            rsf_version=args.rsf_version,
            log_level=args.log_level,
        )
    except ConfigError as exc:
        print(f"Configuration invalide: {exc}", file=sys.stderr)
        return 2
    setup_logging(config.reports_dir, config.log_level)
    try:
        summary = run(config)
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        LOGGER.error("T9 interrompu: %s", exc)
        return 1
    return 0 if summary["counts"]["failed_checks"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
