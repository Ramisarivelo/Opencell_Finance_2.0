#!/usr/bin/env python
"""T7 - Kaplan-Meier : courbes, quantiles et replis documentes.

References :
- Specification etape T7 : courbes/quantiles par sous-population, censures
  conservees, quantiles hors support laisses indisponibles ;
- Guide J1 : Kaplan-Meier pour la distribution du delai ;
- Specification 8.2 : estimateur A, client -> categorie -> global.

Ce script :
- lit le jeu T6 par partition et ne retient que les lignes modelisables ;
- ajuste un Kaplan-Meier global, par categorie et par client sur chaque train
  de developpement (selection, calibration) ;
- produit les courbes, quantiles P10/P50/P90 et les predictions de developpement
  avec repli hierarchique ;
- compare le P50 aux references medianes sur les memes lignes ;
- exclut le test final 2026 de toute estimation et de tout score.

Aucun modele final n'est selectionne ou publie.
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
from opencell_payment.baselines import (
    BASELINE_B1,
    BASELINE_B3,
    fit_median_baselines,
    predict_median_delay,
)
from opencell_payment.config import (
    DEFAULT_T7_CONFIG,
    ConfigError,
    T7Config,
)
from opencell_payment.io import sha256_file
from opencell_payment.metrics import delay_metrics, relative_mae_gain
from opencell_payment.survival_models import (
    GROUP_CATEGORY,
    GROUP_CLIENT,
    GROUP_GLOBAL,
    QUANTILE_ESTIMATED,
    QUANTILE_UNAVAILABLE,
    SOURCE_UNAVAILABLE,
    collect_group_tables,
    fit_hierarchical_km,
    predict_km_quantiles,
    quantile_label,
)

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.kaplan_meier_t7")

CURVES_CSV = "t7_curves.csv"
QUANTILES_CSV = "t7_quantiles.csv"
PREDICTIONS_CSV = "t7_predictions_dev.csv"
SCORES_CSV = "t7_scores_dev.csv"
CHECKS_CSV = "t7_checks.csv"
SUMMARY_JSON = "t7_summary.json"
REPORT_MD = "t7_kaplan_meier_report.md"
REPORT_JSON = "t7_kaplan_meier_report.json"
LOG_FILENAME = "t7_kaplan_meier_run.log"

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
            f"| *... {len(frame) - max_rows} lignes supplementaires dans le CSV* |"
            + "  |" * (len(view.columns) - 1)
        )
    return "\n".join(lines) + "\n"


def _sha(path: Path) -> str | None:
    return sha256_file(path) if path.exists() else None


def _read_dataset(path: Path) -> pd.DataFrame:
    if not path.exists():
        raise FileNotFoundError(f"T7: jeu T6 introuvable {path}")
    frame = pd.read_csv(path, dtype="string", low_memory=False)
    missing = sorted(set(REQUIRED_COLUMNS) - set(frame.columns))
    if missing:
        raise ValueError(f"T7: colonnes absentes {missing}")
    return frame


def _as_bool(series: pd.Series) -> pd.Series:
    return (
        series.astype("string")
        .str.strip()
        .str.lower()
        .isin({"true", "1", "yes"})
    )


def prepare_dataset(frame: pd.DataFrame) -> pd.DataFrame:
    """Normalise les types minimaux sans modifier les cibles T5/T6."""
    work = frame.copy()
    for column in ("invoice_date", "cutoff_date", "start_date", "end_date"):
        if column in work.columns:
            work[column] = pd.to_datetime(work[column], errors="coerce")
    work["event_num"] = pd.to_numeric(work["event"], errors="coerce")
    work["duration_num"] = pd.to_numeric(work["duration_days"], errors="coerce")
    work["eligible_bool"] = _as_bool(work["model_eligible"])
    work["duration_days"] = work["duration_num"]
    work["event"] = work["event_num"]
    return work


def _check_row(check_id: str, status: bool, detail: str) -> dict[str, object]:
    return {
        "check_id": check_id,
        "status": "PASS" if status else "FAIL",
        "detail": detail,
    }


def _partition_rows(dataset: pd.DataFrame, config: T7Config) -> pd.DataFrame:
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
        "KM_P50": "km_P50",
        "B1_GLOBAL_MEDIAN": "B1_delay",
        "B3_CLIENT_MEDIAN": "B3_delay",
    }
    rows: list[dict[str, object]] = []
    observed_actual = actual.loc[observed]
    for method, column in methods.items():
        predicted = pd.to_numeric(predictions[column], errors="coerce")
        observed_predicted = predicted.loc[observed]
        metrics = delay_metrics(observed_actual, observed_predicted)
        gain = relative_mae_gain(
            observed_actual,
            observed_predicted,
            pd.to_numeric(predictions["B3_delay"], errors="coerce").loc[observed],
        )
        coverage_observed = (
            float(predicted.loc[observed].notna().mean()) if observed.any() else float("nan")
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
            "coverage_observed": coverage_observed,
            "n_available_observed": int((predicted.notna() & observed).sum()),
            "n_negative_delay": int(observed_predicted.lt(0).sum()),
            "mae_gain_vs_B3": gain["gain"],
            "n_gain_paired": int(gain["n"]),
        }
        for key, value in metrics.items():
            row[key] = value
        row["n_evaluated"] = metrics.get("n")
        rows.append(row)
    return rows


def _build_checks(
    dataset: pd.DataFrame,
    eligible: pd.DataFrame,
    train: pd.DataFrame,
    predictions: pd.DataFrame,
    curves: pd.DataFrame,
    quantiles: pd.DataFrame,
    scores: pd.DataFrame,
    config: T7Config,
) -> pd.DataFrame:
    checks: list[dict[str, object]] = []

    bad_targets = eligible.loc[
        eligible["duration_days"].isna()
        | eligible["duration_days"].lt(0)
        | ~eligible["event"].isin([0, 1])
    ]
    checks.append(
        _check_row(
            "T7-01",
            bad_targets.empty,
            f"cibles eligibles invalides: {len(bad_targets)}",
        )
    )

    forecast_rows = int(eligible["Source"].astype("string").eq("Forecast").sum())
    checks.append(
        _check_row(
            "T7-02",
            forecast_rows == 0,
            f"lignes Forecast dans l'estimation: {forecast_rows}",
        )
    )

    train_censored = int(train["event"].eq(0).sum())
    global_summaries = quantiles.loc[quantiles["group_type"].eq(GROUP_GLOBAL)]
    fit_censored = int(
        global_summaries.groupby("fit_partition_id")["n_censored"].first().sum()
    )
    checks.append(
        _check_row(
            "T7-03",
            train_censored > 0 and train_censored == fit_censored,
            f"censures du train conservees: {train_censored} (ajustements: {fit_censored})",
        )
    )

    prediction_blocks = set(predictions["block"].dropna().astype(str))
    score_blocks = set(scores["block"].dropna().astype(str))
    forbidden_blocks = {"test"}
    checks.append(
        _check_row(
            "T7-04",
            not (prediction_blocks & forbidden_blocks)
            and not (score_blocks & forbidden_blocks),
            f"blocs de prediction: {sorted(prediction_blocks)}; blocs de score: {sorted(score_blocks)}",
        )
    )

    estimated = quantiles.loc[quantiles["status"].eq(QUANTILE_ESTIMATED)]
    non_estimated = quantiles.loc[~quantiles["status"].eq(QUANTILE_ESTIMATED)]
    estimated_invalid = estimated.loc[
        estimated["quantile_days"].isna()
        | estimated["max_support_days"].isna()
        | estimated["quantile_days"].lt(0)
        | estimated["quantile_days"].gt(estimated["max_support_days"])
    ]
    non_estimated_values = non_estimated.loc[non_estimated["quantile_days"].notna()]
    checks.append(
        _check_row(
            "T7-05",
            estimated_invalid.empty and non_estimated_values.empty,
            (
                f"quantiles estimes hors support: {len(estimated_invalid)}; "
                f"valeurs presentes sans statut estime: {len(non_estimated_values)}"
            ),
        )
    )

    monotonic_violations = 0
    available = predictions.loc[
        predictions[["km_P10", "km_P50", "km_P90"]].notna().all(axis=1)
    ]
    if not available.empty:
        monotonic_violations = int(
            (
                available["km_P10"].gt(available["km_P50"])
                | available["km_P50"].gt(available["km_P90"])
            ).sum()
        )
    checks.append(
        _check_row(
            "T7-06",
            monotonic_violations == 0,
            f"violations P10 <= P50 <= P90: {monotonic_violations}",
        )
    )

    curve_violations = 0
    if not curves.empty:
        for _, group in curves.groupby(
            ["fit_partition_id", "group_type", "group_value"], dropna=False
        ):
            group = group.sort_values("time", kind="mergesort")
            if group["survival"].diff().dropna().gt(1e-12).any():
                curve_violations += 1
            if group["at_risk"].le(0).any():
                curve_violations += 1
            if group["n_events"].gt(group["at_risk"]).any():
                curve_violations += 1
            if group["n_censored"].gt(group["at_risk"]).any():
                curve_violations += 1
    checks.append(
        _check_row(
            "T7-07",
            curve_violations == 0,
            f"violations de courbe (monotonie / a-risque): {curve_violations}",
        )
    )

    allowed_sources = {GROUP_CLIENT, GROUP_CATEGORY, GROUP_GLOBAL, SOURCE_UNAVAILABLE}
    bad_sources = predictions.loc[~predictions["km_P50_source"].isin(allowed_sources)]
    bad_methods = predictions.loc[
        predictions["km_P50_source"].ne(SOURCE_UNAVAILABLE)
        & predictions["km_P50_method"].ne(
            "KM_" + predictions["km_P50_source"].astype("string")
        )
    ]
    checks.append(
        _check_row(
            "T7-08",
            bad_sources.empty and bad_methods.empty,
            f"sources de repli invalides: {len(bad_sources)}; methodes incoherentes: {len(bad_methods)}",
        )
    )

    checks.append(
        _check_row(
            "T7-09",
            not (score_blocks & forbidden_blocks),
            f"scores produits uniquement sur le developpement: {sorted(score_blocks)}",
        )
    )

    test_rows = int(dataset["block"].astype("string").eq("test").sum())
    checks.append(
        _check_row(
            "T7-10",
            test_rows >= 0 and not predictions["block"].astype("string").eq("test").any(),
            f"lignes test presentes dans T6={test_rows}, utilisees en prediction=0",
        )
    )
    return pd.DataFrame(checks, columns=["check_id", "status", "detail"])


def _save_figures(
    curves: pd.DataFrame,
    quantiles: pd.DataFrame,
    predictions: pd.DataFrame,
    figures_dir: Path,
) -> dict[str, dict[str, Any]]:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    figures_dir.mkdir(parents=True, exist_ok=True)
    outputs: dict[str, dict[str, Any]] = {}

    global_curves = curves.loc[curves["group_type"].eq(GROUP_GLOBAL)]
    if not global_curves.empty:
        fig, ax = plt.subplots(figsize=(9, 5))
        for partition_id, group in global_curves.groupby("fit_partition_id", sort=True):
            group = group.sort_values("time", kind="mergesort")
            ax.step(
                group["time"],
                group["survival"],
                where="post",
                label=str(partition_id),
            )
        global_p50 = quantiles.loc[
            quantiles["group_type"].eq(GROUP_GLOBAL)
            & quantiles["quantile"].eq("P50")
            & quantiles["status"].eq(QUANTILE_ESTIMATED)
        ]
        for _, row in global_p50.iterrows():
            ax.axvline(float(row["quantile_days"]), linestyle=":", linewidth=1)
        ax.set_title("Kaplan-Meier global - delai de reglement")
        ax.set_xlabel("Jours depuis la date de facture")
        ax.set_ylabel("Probabilite de non-paiement")
        ax.set_ylim(0, 1.02)
        ax.grid(alpha=0.25)
        ax.legend(title="Partition d'ajustement")
        fig.tight_layout()
        path = figures_dir / "t7_km_global.png"
        fig.savefig(path, dpi=140)
        plt.close(fig)
        outputs["km_global"] = {"file": str(path), "bytes": path.stat().st_size}

    categories = curves.loc[curves["group_type"].eq(GROUP_CATEGORY)]
    if not categories.empty:
        supported = categories.loc[categories["support_ok"].fillna(False)]
        if not supported.empty:
            partition_id = str(
                supported.groupby("fit_partition_id")["n_observations"]
                .sum()
                .idxmax()
            )
            subset = supported.loc[supported["fit_partition_id"].eq(partition_id)]
            fig, ax = plt.subplots(figsize=(9, 5))
            for category, group in subset.groupby("group_value", sort=True):
                group = group.sort_values("time", kind="mergesort")
                ax.step(
                    group["time"],
                    group["survival"],
                    where="post",
                    label=str(category),
                )
            ax.set_title(f"Kaplan-Meier par categorie - {partition_id}")
            ax.set_xlabel("Jours depuis la date de facture")
            ax.set_ylabel("Probabilite de non-paiement")
            ax.set_ylim(0, 1.02)
            ax.grid(alpha=0.25)
            ax.legend(title="Categorie", fontsize=8)
            fig.tight_layout()
            path = figures_dir / "t7_km_categories.png"
            fig.savefig(path, dpi=140)
            plt.close(fig)
            outputs["km_categories"] = {"file": str(path), "bytes": path.stat().st_size}

    if not predictions.empty:
        fallback = predictions["km_P50_source"].astype("string").value_counts()
        fig, ax = plt.subplots(figsize=(7, 4))
        fallback.plot(kind="bar", ax=ax, color="#4472c4")
        ax.set_title("Niveau de repli du P50 - developpement")
        ax.set_xlabel("Source du P50")
        ax.set_ylabel("Nombre de lignes")
        ax.grid(axis="y", alpha=0.25)
        fig.tight_layout()
        path = figures_dir / "t7_p50_fallback.png"
        fig.savefig(path, dpi=140)
        plt.close(fig)
        outputs["p50_fallback"] = {"file": str(path), "bytes": path.stat().st_size}

        observed = predictions.loc[
            predictions["event"].eq(1) & predictions["km_P50"].notna()
        ]
        if not observed.empty:
            fig, ax = plt.subplots(figsize=(6, 6))
            ax.scatter(
                observed["duration_days"],
                observed["km_P50"],
                alpha=0.55,
                s=18,
                color="#4472c4",
            )
            maximum = float(
                max(observed["duration_days"].max(), observed["km_P50"].max())
            )
            ax.plot([0, maximum], [0, maximum], linestyle="--", color="grey", linewidth=1)
            ax.set_title("P50 Kaplan-Meier vs delai observe - developpement")
            ax.set_xlabel("Delai observe (jours)")
            ax.set_ylabel("P50 predit (jours)")
            ax.grid(alpha=0.25)
            fig.tight_layout()
            path = figures_dir / "t7_p50_vs_actual.png"
            fig.savefig(path, dpi=140)
            plt.close(fig)
            outputs["p50_vs_actual"] = {"file": str(path), "bytes": path.stat().st_size}

    return outputs


def run(config: T7Config) -> dict[str, Any]:
    started = time.perf_counter()
    run_id = uuid.uuid4().hex[:12]
    generated_at = datetime.now(timezone.utc)
    LOGGER.info("T7 run %s | version=%s", run_id, config.km_version)

    dataset = prepare_dataset(_read_dataset(config.t6_dataset_csv_path))
    eligible = dataset.loc[dataset["eligible_bool"]].copy()
    if eligible.empty:
        raise ValueError("T7: aucune ligne eligible au model")
    LOGGER.info(
        "Entrees T6: %d lignes, %d eligibles, %d test exclues",
        len(dataset),
        len(eligible),
        int(dataset["block"].astype("string").eq("test").sum()),
    )

    partitions = _partition_rows(dataset, config)
    if partitions.empty:
        raise ValueError("T7: aucune partition de developpement")

    curve_frames: list[pd.DataFrame] = []
    quantile_frames: list[pd.DataFrame] = []
    summary_frames: list[pd.DataFrame] = []
    prediction_frames: list[pd.DataFrame] = []
    score_rows: list[dict[str, object]] = []
    predictors: list[dict[str, object]] = []

    for _, partition in partitions.iterrows():
        partition_id = str(partition["partition_id"])
        block = str(partition["block"])
        fold_id = str(partition["fold_id"])
        train = eligible.loc[eligible["partition_id"].eq(partition_id)].copy()
        if train.empty:
            continue
        fit_cutoff = pd.Timestamp(train["cutoff_date"].iloc[0])
        predictor = fit_hierarchical_km(
            train,
            quantiles=config.quantiles,
            confidence_level=config.confidence_level,
            min_global_observations=config.min_global_observations,
            min_global_events=config.min_global_events,
            min_category_observations=config.min_category_observations,
            min_category_events=config.min_category_events,
            min_client_observations=config.min_client_observations,
            min_client_events=config.min_client_events,
            fit_partition_id=partition_id,
            fit_cutoff=fit_cutoff,
        )
        predictors.append(predictor.to_dict())
        curves, quantiles, summaries = collect_group_tables(
            predictor,
            fit_partition_id=partition_id,
            block=block,
            fold_id=fold_id,
            fit_cutoff=fit_cutoff,
        )
        curve_frames.append(curves)
        quantile_frames.append(quantiles)
        summary_frames.append(summaries)

        eval_partitions = (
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
        for eval_partition_id in sorted(str(value) for value in eval_partitions):
            evaluation = eligible.loc[
                eligible["partition_id"].eq(eval_partition_id)
            ].copy()
            if evaluation.empty:
                continue
            predictions = predict_km_quantiles(evaluation, predictor)
            predictions["fit_partition_id"] = partition_id
            predictions["eval_partition_id"] = eval_partition_id
            predictions["km_version"] = config.km_version

            baseline_model = fit_median_baselines(
                train,
                fitted_cutoff=fit_cutoff,
            )
            b1_delay, _ = predict_median_delay(evaluation, baseline_model, BASELINE_B1)
            b3_delay, b3_level = predict_median_delay(
                evaluation, baseline_model, BASELINE_B3
            )
            predictions["B1_delay"] = b1_delay.to_numpy()
            predictions["B3_delay"] = b3_delay.to_numpy()
            predictions["B3_fallback"] = b3_level.to_numpy()
            prediction_frames.append(predictions)

            role = str(evaluation["role"].iloc[0])
            score_rows.extend(
                _score_partition(
                    predictions,
                    partition_id=eval_partition_id,
                    block=block,
                    fold_id=fold_id,
                    role=role,
                )
            )

    curves = (
        pd.concat(curve_frames, ignore_index=True)
        if curve_frames
        else pd.DataFrame()
    )
    quantiles = (
        pd.concat(quantile_frames, ignore_index=True)
        if quantile_frames
        else pd.DataFrame()
    )
    summaries = (
        pd.concat(summary_frames, ignore_index=True)
        if summary_frames
        else pd.DataFrame()
    )
    predictions = (
        pd.concat(prediction_frames, ignore_index=True)
        if prediction_frames
        else pd.DataFrame()
    )
    scores = pd.DataFrame(score_rows)
    if not scores.empty:
        scores = scores.sort_values(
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
        curves,
        quantiles,
        scores,
        config,
    )
    failed_checks = int(checks["status"].eq("FAIL").sum())

    config.t7_dir.mkdir(parents=True, exist_ok=True)
    config.reports_dir.mkdir(parents=True, exist_ok=True)
    outputs = {
        "curves": _to_csv(curves, config.t7_dir / CURVES_CSV),
        "quantiles": _to_csv(quantiles, config.t7_dir / QUANTILES_CSV),
        "predictions": _to_csv(predictions, config.t7_dir / PREDICTIONS_CSV),
        "scores": _to_csv(scores, config.t7_dir / SCORES_CSV),
        "checks": _to_csv(checks, config.t7_dir / CHECKS_CSV),
    }
    outputs["figures"] = _save_figures(
        curves, quantiles, predictions, config.figures_dir
    )

    p50 = predictions["km_P50"] if not predictions.empty else pd.Series(dtype="float64")
    p50_status = (
        predictions["km_P50_status"].astype("string")
        if not predictions.empty
        else pd.Series(dtype="string")
    )
    source_counts = (
        predictions["km_P50_source"].astype("string").value_counts().to_dict()
        if not predictions.empty
        else {}
    )
    quantile_counts = (
        quantiles.groupby(["quantile", "status"]).size().reset_index(name="n")
        if not quantiles.empty
        else pd.DataFrame(columns=["quantile", "status", "n"])
    )
    observed_dev = (
        int(
            (
                predictions["event"].eq(1)
                & predictions["duration_days"].notna()
            ).sum()
        )
        if not predictions.empty
        else 0
    )

    summary = {
        "run_id": run_id,
        "generated_at": generated_at.isoformat(),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "km_version": config.km_version,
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
            "test_rows_excluded": int(
                dataset["block"].astype("string").eq("test").sum()
            ),
            "fit_partitions": int(len(partitions)),
            "eval_partitions": int(
                predictions["eval_partition_id"].nunique()
                if not predictions.empty
                else 0
            ),
            "clients": int(
                train_used["client_id"].astype("string").nunique()
            ),
            "categories": int(
                train_used["revenue_category"].astype("string").nunique()
            ),
            "p50_estimated": int(
                p50_status.eq(QUANTILE_ESTIMATED).sum()
            ),
            "p50_unavailable": int(
                p50_status.eq(QUANTILE_UNAVAILABLE).sum()
            ),
            "failed_checks": failed_checks,
        },
        "thresholds": {
            "global_observations": config.min_global_observations,
            "global_events": config.min_global_events,
            "category_observations": config.min_category_observations,
            "category_events": config.min_category_events,
            "client_observations": config.min_client_observations,
            "client_events": config.min_client_events,
            "confidence_level": config.confidence_level,
            "quantiles": list(config.quantiles),
        },
        "fallback_counts": {str(key): int(value) for key, value in source_counts.items()},
        "quantile_status_counts": quantile_counts.to_dict("records"),
        "predictors": predictors,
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
            "platform": platform.platform(),
        },
    }

    report_json = config.reports_dir / REPORT_JSON
    summary_json = config.t7_dir / SUMMARY_JSON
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
                "bias_days",
                "mae_gain_vs_B3",
            )
            if column in scores.columns
        ],
    ]
    fallback_table = pd.DataFrame(
        [
            {"source_p50": key, "n": value}
            for key, value in sorted(summary["fallback_counts"].items())
        ]
    )
    markdown = "\n".join(
        [
            "# T7 - Kaplan-Meier",
            "",
            f"- Run : `{run_id}`",
            f"- Version : `{config.km_version}`",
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
            "",
            "## Quantiles",
            "",
            f"- P50 estimes : **{summary['counts']['p50_estimated']:,}**",
            f"- P50 indisponibles : **{summary['counts']['p50_unavailable']:,}**",
            "",
            _md_table(fallback_table),
            "## Scores de developpement",
            "",
            "Le test final 2026 n'est ni predit ni score ici. Les scores portent sur",
            "les validations de selection et la calibration, sans reglage sur le test.",
            "",
            _md_table(score_view),
            "## Controles",
            "",
            f"- Echecs : **{failed_checks}**",
            "",
            _md_table(checks),
            "## Limites",
            "",
            "- Les quantiles non atteints restent vides avec un code de raison.",
            "- Le repli est choisi sur le P50 (client -> categorie -> global), puis",
            "  P10/P90 sont lus sur la meme courbe pour rester coherents.",
            "- Les seuils de support sont provisoires et n'ont pas ete choisis sur le test.",
            "- Le test 2026 reste gele ; aucun modele final n'est selectionne en T7.",
            "- Cox et RSF ne sont pas implementes ici (T8/T9).",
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
    config.t7_dir.joinpath(SUMMARY_JSON).write_text(
        json.dumps(_jsonable(summary), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    LOGGER.info(
        "T7 termine: %d courbes, %d predictions, %d echec(s), %s",
        len(curves),
        len(predictions),
        failed_checks,
        "PASS" if failed_checks == 0 else "FAIL",
    )
    return summary


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="T7 - Kaplan-Meier")
    parser.add_argument(
        "--t6-dataset-csv",
        type=Path,
        default=DEFAULT_T7_CONFIG.t6_dataset_csv_path,
    )
    parser.add_argument("--t7-dir", type=Path, default=DEFAULT_T7_CONFIG.t7_dir)
    parser.add_argument("--reports-dir", type=Path, default=DEFAULT_T7_CONFIG.reports_dir)
    parser.add_argument("--figures-dir", type=Path, default=DEFAULT_T7_CONFIG.figures_dir)
    parser.add_argument("--km-version", default=DEFAULT_T7_CONFIG.km_version)
    parser.add_argument("--log-level", default=DEFAULT_T7_CONFIG.log_level)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        config = T7Config(
            t6_dataset_csv_path=args.t6_dataset_csv,
            t7_dir=args.t7_dir,
            reports_dir=args.reports_dir,
            figures_dir=args.figures_dir,
            km_version=args.km_version,
            log_level=args.log_level,
        )
    except ConfigError as exc:
        print(f"Configuration invalide: {exc}", file=sys.stderr)
        return 2
    setup_logging(config.reports_dir, config.log_level)
    try:
        summary = run(config)
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        LOGGER.error("T7 interrompu: %s", exc)
        return 1
    return 0 if summary["counts"]["failed_checks"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
