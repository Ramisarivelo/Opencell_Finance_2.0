#!/usr/bin/env python
"""T8 - Cox a risques proportionnels penalise, developpement uniquement.

References :
- Specification etape T8 : Cox regularise, diagnostics, courbes et quantiles
  estimables, convergence et hypotheses verifiees ;
- guide J2 : Cox sans traduction abusive des hazard ratios en jours ;
- D-T5-04 : le test final 2026 reste gele.

Ce script :
- lit le jeu T6 par partition et retient les lignes modelisables ;
- ajuste un Cox ridge (Breslow) sur chaque train de developpement S1, S2 et
  calibration, puis Kaplan-Meier sur les memes trains pour comparaison ;
- produit coefficients, diagnostics (convergence, colinearite, PH approche,
  stabilite temporelle, influence), courbes de base et quantiles ;
- evalue Cox, Kaplan-Meier, B1 et B3 sur les memes lignes de validation ;
- exclut le test final 2026 de tout ajustement et de tout score.

Aucun modele final n'est selectionne ou publie en T8.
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
    DEFAULT_T8_CONFIG,
    T8_FORBIDDEN_FEATURES,
    ConfigError,
    T8Config,
)
from opencell_payment.cox_scope import add_cox_profile_scope, compare_cox_profile_scope
from opencell_payment.features import rebuild_history_features_as_of
from opencell_payment.io import sha256_file
from opencell_payment.metrics import delay_metrics, relative_mae_gain
from opencell_payment.survival_models import (
    COX_METHOD,
    COX_SOURCE,
    QUANTILE_ESTIMATED,
    QUANTILE_UNAVAILABLE,
    CoxFeatureSpec,
    fit_cox_ph,
    fit_hierarchical_km,
    predict_km_quantiles,
)

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.cox_t8")

COEFFICIENTS_CSV = "t8_cox_coefficients.csv"
FITS_CSV = "t8_cox_fits.csv"
DIAGNOSTICS_CSV = "t8_cox_diagnostics.csv"
PH_TESTS_CSV = "t8_cox_ph_tests.csv"
BASELINE_CSV = "t8_cox_baseline.csv"
QUANTILES_CSV = "t8_cox_quantiles.csv"
PREDICTIONS_CSV = "t8_cox_predictions_dev.csv"
SCORES_CSV = "t8_cox_scores_dev.csv"
CHECKS_CSV = "t8_cox_checks.csv"
SUMMARY_JSON = "t8_summary.json"
REPORT_MD = "t8_cox_report.md"
REPORT_JSON = "t8_cox_report.json"
LOG_FILENAME = "t8_cox_run.log"

REQUIRED_COLUMNS: tuple[str, ...] = (
    "partition_id",
    "block",
    "fold_id",
    "role",
    "cutoff_date",
    "canonical_invoice_id",
    "Source",
    "invoice_date",
    "date_paid",
    "feature_cutoff",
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
        raise FileNotFoundError(f"T8: jeu T6 introuvable {path}")
    frame = pd.read_csv(path, dtype="string", low_memory=False)
    missing = sorted(set(REQUIRED_COLUMNS) - set(frame.columns))
    if missing:
        raise ValueError(f"T8: colonnes absentes {missing}")
    return frame


def _as_bool(series: pd.Series) -> pd.Series:
    return series.astype("string").str.strip().str.lower().isin({"true", "1", "yes"})


def prepare_dataset(frame: pd.DataFrame) -> pd.DataFrame:
    work = frame.copy()
    for column in (
        "invoice_date",
        "date_paid",
        "feature_cutoff",
        "cutoff_date",
        "start_date",
        "end_date",
    ):
        if column in work.columns:
            work[column] = pd.to_datetime(work[column], errors="coerce")
    work["event"] = pd.to_numeric(work["event"], errors="coerce")
    work["duration_days"] = pd.to_numeric(work["duration_days"], errors="coerce")
    work["eligible_bool"] = _as_bool(work["model_eligible"])
    return work


def _check_row(check_id: str, status: bool, detail: str) -> dict[str, object]:
    return {"check_id": check_id, "status": "PASS" if status else "FAIL", "detail": detail}


def _partition_rows(dataset: pd.DataFrame, config: T8Config) -> pd.DataFrame:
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
        "COX_P50": "cox_P50",
        "KM_P50": "km_P50",
        "B1_GLOBAL_MEDIAN": "B1_delay",
        "B3_CLIENT_MEDIAN": "B3_delay",
    }
    km_reference = pd.to_numeric(predictions["km_P50"], errors="coerce")
    rows: list[dict[str, object]] = []
    observed_actual = actual.loc[observed]
    for method, column in methods.items():
        predicted = pd.to_numeric(predictions[column], errors="coerce")
        observed_predicted = predicted.loc[observed]
        metrics = delay_metrics(observed_actual, observed_predicted)
        gain_b3 = relative_mae_gain(
            observed_actual,
            observed_predicted,
            pd.to_numeric(predictions["B3_delay"], errors="coerce").loc[observed],
        )
        gain_km = relative_mae_gain(
            observed_actual, observed_predicted, km_reference.loc[observed]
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
    diagnostics: pd.DataFrame,
    ph_tests: pd.DataFrame,
    scores: pd.DataFrame,
    design_features: set[str],
    config: T8Config,
) -> pd.DataFrame:
    checks: list[dict[str, object]] = []

    bad_targets = eligible.loc[
        eligible["duration_days"].isna()
        | eligible["duration_days"].lt(0)
        | ~eligible["event"].isin([0, 1])
    ]
    checks.append(_check_row("T8-01", bad_targets.empty, f"cibles eligibles invalides: {len(bad_targets)}"))

    forecast_rows = int(
        eligible["Source"].astype("string").eq("Forecast").sum()
    )
    checks.append(_check_row("T8-02", forecast_rows == 0, f"lignes Forecast dans le Cox: {forecast_rows}"))

    converged = fits.loc[fits["converged"].fillna(False)]
    checks.append(
        _check_row(
            "T8-03",
            len(fits) > 0 and len(converged) == len(fits),
            f"ajustements convergés: {len(converged)}/{len(fits)}",
        )
    )

    train_censored = int(train_used["event"].eq(0).sum())
    fit_censored = int(fits["n_censored"].fillna(0).sum())
    checks.append(
        _check_row(
            "T8-04",
            train_censored == fit_censored,
            f"censures du train conservees: {train_censored} (ajustements: {fit_censored})",
        )
    )

    forbidden_blocks = {"test"}
    prediction_blocks = set(predictions["block"].dropna().astype(str))
    score_blocks = set(scores["block"].dropna().astype(str))
    checks.append(
        _check_row(
            "T8-05",
            not (prediction_blocks & forbidden_blocks)
            and not (score_blocks & forbidden_blocks),
            f"blocs de prediction: {sorted(prediction_blocks)}; blocs de score: {sorted(score_blocks)}",
        )
    )

    available = predictions.loc[
        predictions[["cox_P10", "cox_P50", "cox_P90"]].notna().all(axis=1)
    ]
    monotonic_violations = 0
    if not available.empty:
        monotonic_violations = int(
            (
                available["cox_P10"].gt(available["cox_P50"])
                | available["cox_P50"].gt(available["cox_P90"])
            ).sum()
        )
    checks.append(
        _check_row(
            "T8-06",
            monotonic_violations == 0,
            f"violations P10 <= P50 <= P90: {monotonic_violations}",
        )
    )

    non_estimated = predictions.loc[
        ~predictions["cox_P50_status"].isin([QUANTILE_ESTIMATED])
    ]
    non_estimated_values = non_estimated.loc[non_estimated["cox_P50"].notna()]
    checks.append(
        _check_row(
            "T8-07",
            non_estimated_values.empty,
            f"valeurs P50 presentes sans statut estime: {len(non_estimated_values)}",
        )
    )

    ph_ok = (
        not ph_tests.empty
        and ph_tests.groupby("fit_partition_id")["ph_p_value"].apply(
            lambda values: values.notna().any()
        ).all()
    )
    stability_ok = diagnostics["stability_status"].eq("COMPUTED").all()
    checks.append(
        _check_row(
            "T8-08",
            bool(ph_ok) and bool(stability_ok),
            f"diagnostics PH: {bool(ph_ok)}; stabilite calculee: {bool(stability_ok)}",
        )
    )

    forbidden = sorted(design_features & set(T8_FORBIDDEN_FEATURES))
    checks.append(
        _check_row(
            "T8-09",
            not forbidden,
            f"features interdites dans la conception: {forbidden}",
        )
    )

    test_rows = int(dataset["block"].astype("string").eq("test").sum())
    checks.append(
        _check_row(
            "T8-10",
            test_rows >= 0
            and not predictions["block"].astype("string").eq("test").any()
            and not scores["block"].astype("string").eq("test").any(),
            f"lignes test T6={test_rows}, utilisees en prediction/score=0",
        )
    )

    min_events_ok = (fits["n_events"].fillna(0) >= config.min_train_events).all()
    checks.append(
        _check_row(
            "T8-11",
            bool(min_events_ok),
            f"support minimum ({config.min_train_events} evenements) respecte: {bool(min_events_ok)}",
        )
    )

    method_is_cox = predictions.loc[
        predictions["cox_P50"].notna()
        & predictions["cox_P50_method"].ne(COX_METHOD)
    ]
    checks.append(
        _check_row(
            "T8-12",
            method_is_cox.empty,
            f"methodes Cox incoherentes: {len(method_is_cox)}",
        )
    )

    if {"feature_cutoff", "fit_cutoff"}.issubset(predictions.columns):
        feature_cutoff = pd.to_datetime(predictions["feature_cutoff"], errors="coerce")
        fit_cutoff = pd.to_datetime(predictions["fit_cutoff"], errors="coerce")
        origin_violations = int(
            (feature_cutoff.isna() | fit_cutoff.isna() | feature_cutoff.gt(fit_cutoff)).sum()
        )
        checks.append(
            _check_row(
                "T8-13",
                origin_violations == 0,
                f"features postérieures au cutoff du fit: {origin_violations}",
            )
        )
    else:
        origin_violations = len(predictions)
        checks.append(_check_row("T8-13", False, "cutoff de feature ou de fit absent"))

    training_sources = set(train_used["Source"].dropna().astype(str))
    non_historical_sources = sorted(training_sources - {"Legacy", "Pennylane"})
    legacy_rows = int(train_used["Source"].astype("string").eq("Legacy").sum())
    checks.append(
        _check_row(
            "T8-14",
            legacy_rows > 0 and not non_historical_sources,
            f"train Legacy={legacy_rows}; sources hors historique={non_historical_sources}",
        )
    )
    return pd.DataFrame(checks, columns=["check_id", "status", "detail"])


def _save_figures(
    baseline: pd.DataFrame,
    coefficients: pd.DataFrame,
    scores: pd.DataFrame,
    ph_tests: pd.DataFrame,
    predictions: pd.DataFrame,
    figures_dir: Path,
) -> dict[str, dict[str, Any]]:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    figures_dir.mkdir(parents=True, exist_ok=True)
    outputs: dict[str, dict[str, Any]] = {}

    if not baseline.empty:
        fig, ax = plt.subplots(figsize=(9, 5))
        for partition_id, group in baseline.groupby("fit_partition_id", sort=True):
            group = group.sort_values("time", kind="mergesort")
            ax.step(group["time"], group["survival"], where="post", label=str(partition_id))
        ax.set_title("Cox - survie de base (profil de reference X=0)")
        ax.set_xlabel("Jours depuis la date de facture")
        ax.set_ylabel("Probabilite de non-paiement")
        ax.set_ylim(0, 1.02)
        ax.grid(alpha=0.25)
        ax.legend(title="Partition d'ajustement", fontsize=8)
        fig.tight_layout()
        path = figures_dir / "t8_cox_baseline_survival.png"
        fig.savefig(path, dpi=140)
        plt.close(fig)
        outputs["baseline_survival"] = {"file": str(path), "bytes": path.stat().st_size}

    if not coefficients.empty:
        latest = str(coefficients["fit_partition_id"].iloc[-1])
        subset = coefficients.loc[coefficients["fit_partition_id"].eq(latest)].copy()
        subset["abs_beta"] = subset["beta"].abs()
        subset = subset.sort_values("abs_beta", ascending=False).head(15)
        fig, ax = plt.subplots(figsize=(9, 6))
        ax.barh(subset["feature"], subset["beta"], color="#4472c4")
        ax.axvline(0, color="black", linewidth=1)
        ax.set_title(f"Cox - coefficients standardises (|beta| top 15) - {latest}")
        ax.set_xlabel("Coefficient (log hazard ratio)")
        ax.grid(axis="x", alpha=0.25)
        fig.tight_layout()
        path = figures_dir / "t8_cox_coefficients.png"
        fig.savefig(path, dpi=140)
        plt.close(fig)
        outputs["coefficients"] = {"file": str(path), "bytes": path.stat().st_size}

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
            path = figures_dir / "t8_cox_scores.png"
            fig.savefig(path, dpi=140)
            plt.close(fig)
            outputs["scores"] = {"file": str(path), "bytes": path.stat().st_size}

    if not ph_tests.empty:
        fig, ax = plt.subplots(figsize=(9, 5))
        values = ph_tests["ph_p_value"].dropna().to_numpy(dtype="float64")
        ax.hist(values, bins=20, color="#4472c4", alpha=0.85)
        ax.axvline(0.05, color="red", linestyle="--", linewidth=1, label="alpha = 0,05")
        ax.set_title("Diagnostic PH approche - p-values des correlations de Schoenfeld")
        ax.set_xlabel("p-value")
        ax.set_ylabel("Nombre de covariables")
        ax.grid(axis="y", alpha=0.25)
        ax.legend()
        fig.tight_layout()
        path = figures_dir / "t8_cox_ph_pvalues.png"
        fig.savefig(path, dpi=140)
        plt.close(fig)
        outputs["ph_pvalues"] = {"file": str(path), "bytes": path.stat().st_size}

    observed = predictions.loc[
        predictions["event"].eq(1) & predictions["cox_P50"].notna()
    ]
    if not observed.empty:
        fig, ax = plt.subplots(figsize=(6, 6))
        ax.scatter(
            observed["duration_days"],
            observed["cox_P50"],
            alpha=0.55,
            s=18,
            color="#4472c4",
        )
        maximum = float(
            max(observed["duration_days"].max(), observed["cox_P50"].max())
        )
        ax.plot([0, maximum], [0, maximum], linestyle="--", color="grey", linewidth=1)
        ax.set_title("Cox P50 vs delai observe - developpement")
        ax.set_xlabel("Delai observe (jours)")
        ax.set_ylabel("P50 predit (jours)")
        ax.grid(alpha=0.25)
        fig.tight_layout()
        path = figures_dir / "t8_cox_p50_vs_actual.png"
        fig.savefig(path, dpi=140)
        plt.close(fig)
        outputs["p50_vs_actual"] = {"file": str(path), "bytes": path.stat().st_size}
    return outputs


def run(config: T8Config) -> dict[str, Any]:
    started = time.perf_counter()
    run_id = uuid.uuid4().hex[:12]
    generated_at = datetime.now(timezone.utc)
    LOGGER.info("T8 run %s | version=%s", run_id, config.cox_version)

    dataset = prepare_dataset(_read_dataset(config.t6_dataset_csv_path))
    eligible = dataset.loc[dataset["eligible_bool"]].copy()
    if eligible.empty:
        raise ValueError("T8: aucune ligne eligible au modele")
    history_source = dataset.loc[
        :,
        [
            "canonical_invoice_id",
            "Source",
            "client_id",
            "revenue_category",
            "invoice_date",
            "date_paid",
        ],
    ].copy()
    LOGGER.info(
        "Entrees T6: %d lignes, %d eligibles, %d test exclues",
        len(dataset),
        len(eligible),
        int(dataset["block"].astype("string").eq("test").sum()),
    )

    partitions = _partition_rows(dataset, config)
    if partitions.empty:
        raise ValueError("T8: aucune partition de developpement")

    spec = CoxFeatureSpec(
        numeric_columns=config.numeric_features,
        categorical_columns=config.categorical_features,
        min_category_count=config.min_category_count,
    )
    coefficient_frames: list[pd.DataFrame] = []
    fit_rows: list[dict[str, object]] = []
    diagnostic_rows: list[dict[str, object]] = []
    ph_frames: list[pd.DataFrame] = []
    baseline_frames: list[pd.DataFrame] = []
    quantile_frames: list[pd.DataFrame] = []
    prediction_frames: list[pd.DataFrame] = []
    score_rows: list[dict[str, object]] = []
    design_features: set[str] = set()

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
                f"T8: support insuffisant dans {partition_id}: {n_events} evenements "
                f"< {config.min_train_events}"
            )
        fit_cutoff = pd.Timestamp(train["cutoff_date"].iloc[0])
        train_feature_cutoff = pd.to_datetime(train["feature_cutoff"], errors="coerce")
        if train_feature_cutoff.isna().any() or train_feature_cutoff.gt(fit_cutoff).any():
            raise ValueError(
                f"T8: features d'entrainement postérieures au cutoff du fit {partition_id}"
            )
        LOGGER.info(
            "Ajustement Cox %s: %d lignes, %d evenements, %d censures",
            partition_id,
            len(train),
            n_events,
            int(train["event"].eq(0).sum()),
        )
        fit = fit_cox_ph(
            train,
            feature_spec=spec,
            penalty=config.penalty,
            max_iter=config.max_iter,
            tolerance=config.tolerance,
            confidence_level=config.confidence_level,
            fit_partition_id=partition_id,
            fit_cutoff=fit_cutoff,
            ph_alpha=config.ph_alpha,
        )
        design_features.update(fit.feature_names)

        coefficients = fit.coefficient_frame()
        coefficients["block"] = block
        coefficients["fold_id"] = fold_id
        coefficients["cox_version"] = config.cox_version
        coefficient_frames.append(coefficients)

        summary_row = fit.summary()
        summary_row.update(
            {
                "block": block,
                "fold_id": fold_id,
                "cox_version": config.cox_version,
                "converged": fit.converged,
            }
        )
        fit_rows.append(summary_row)
        diagnostic_rows.append(
            {
                "fit_partition_id": partition_id,
                "block": block,
                "fold_id": fold_id,
                "converged": fit.converged,
                "n_iterations": fit.n_iterations,
                "gradient_norm": fit.gradient_norm,
                "log_likelihood": fit.log_likelihood,
                "condition_number": fit.condition_number,
                "max_abs_feature_correlation": fit.max_abs_feature_correlation,
                "max_correlation_pair": json.dumps(
                    list(fit.max_correlation_pair), ensure_ascii=False
                ),
                "n_high_correlations": fit.n_high_correlations,
                "ph_min_p_value": summary_row["ph_min_p_value"],
                "n_ph_flagged": summary_row["n_ph_flagged"],
                "ph_flagged_features": json.dumps(
                    list(fit.ph_flagged_features), ensure_ascii=False
                ),
                "stability_status": fit.stability.get("status"),
                "stability_max_abs_relative_change": fit.stability.get(
                    "max_abs_relative_change"
                ),
                "stability_sign_agreement": fit.stability.get("sign_agreement"),
                "stability_beta_correlation": fit.stability.get("beta_correlation"),
                "stability_max_abs_relative_change_feature": fit.stability.get(
                    "max_abs_relative_change_feature"
                ),
                "stability_n_identifiable_features": fit.stability.get(
                    "n_identifiable_features"
                ),
                "n_events_early": fit.stability.get("n_events_early"),
                "n_events_late": fit.stability.get("n_events_late"),
                "influential_max_abs_standardized_dfbeta": fit.influential_max_abs,
                "influential_count_above_1": fit.influential_count,
            }
        )

        threshold = config.ph_alpha / max(len(fit.ph_pvalues), 1)
        ph_rows = [
            {
                "fit_partition_id": partition_id,
                "block": block,
                "fold_id": fold_id,
                "feature": feature,
                "ph_time_correlation": fit.ph_correlations.get(feature),
                "ph_p_value": fit.ph_pvalues.get(feature),
                "bonferroni_threshold": threshold,
                "flagged": bool(
                    feature in fit.ph_flagged_features
                    or (
                        fit.ph_pvalues.get(feature) is not None
                        and np.isfinite(fit.ph_pvalues.get(feature, np.nan))
                        and fit.ph_pvalues[feature] < threshold
                    )
                ),
            }
            for feature in fit.feature_names
        ]
        ph_frames.append(pd.DataFrame(ph_rows))

        baseline = fit.baseline_frame()
        baseline.insert(0, "block", block)
        baseline.insert(1, "fold_id", fold_id)
        baseline.insert(2, "fit_partition_id", partition_id)
        baseline.insert(3, "fit_cutoff", fit_cutoff)
        baseline_frames.append(baseline)

        reference = fit.reference_quantiles(quantiles=config.quantiles)
        reference["block"] = block
        reference["fold_id"] = fold_id
        reference["fit_cutoff"] = fit_cutoff
        quantile_frames.append(reference)

        km_predictor = fit_hierarchical_km(
            train,
            quantiles=config.quantiles,
            confidence_level=config.confidence_level,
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
            evaluation = rebuild_history_features_as_of(
                history_source,
                evaluation,
                as_of_date=fit_cutoff,
            )
            evaluation["fit_cutoff"] = fit_cutoff
            evaluation["feature_origin_after_fit"] = evaluation["feature_cutoff"].gt(fit_cutoff)
            if evaluation["feature_origin_after_fit"].any():
                raise ValueError(
                    f"T8: features d'evaluation postérieures au cutoff du fit {partition_id}"
                )
            cox_predictions = fit.predict_quantiles(
                evaluation, quantiles=config.quantiles
            )
            cox_predictions = add_cox_profile_scope(
                history_source,
                train,
                cox_predictions,
                fit_cutoff,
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
                cox_predictions[column] = km_predictions[column]

            b1_delay, _ = predict_median_delay(evaluation, baseline_model, BASELINE_B1)
            b3_delay, b3_level = predict_median_delay(
                evaluation, baseline_model, BASELINE_B3
            )
            cox_predictions["B1_delay"] = b1_delay.to_numpy()
            cox_predictions["B3_delay"] = b3_delay.to_numpy()
            cox_predictions["B3_fallback"] = b3_level.to_numpy()
            cox_predictions["fit_partition_id"] = partition_id
            cox_predictions["eval_partition_id"] = evaluation_partition_id
            cox_predictions["cox_version"] = config.cox_version
            prediction_frames.append(cox_predictions)

            role = str(evaluation["role"].iloc[0])
            score_rows.extend(
                _score_partition(
                    cox_predictions,
                    partition_id=evaluation_partition_id,
                    block=block,
                    fold_id=fold_id,
                    role=role,
                )
            )

    if not prediction_frames:
        raise ValueError("T8: aucune prediction de developpement produite")

    coefficients = pd.concat(coefficient_frames, ignore_index=True)
    fits = pd.DataFrame(fit_rows)
    diagnostics = pd.DataFrame(diagnostic_rows)
    ph_tests = pd.concat(ph_frames, ignore_index=True)
    baseline = pd.concat(baseline_frames, ignore_index=True)
    quantiles = pd.concat(quantile_frames, ignore_index=True)
    predictions = pd.concat(prediction_frames, ignore_index=True)
    cox_scope_comparison = compare_cox_profile_scope(predictions)
    origin_violations = int(
        predictions["feature_origin_after_fit"].astype("boolean").fillna(True).sum()
    )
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
        diagnostics,
        ph_tests,
        scores,
        design_features,
        config,
    )
    failed_checks = int(checks["status"].eq("FAIL").sum())

    config.t8_dir.mkdir(parents=True, exist_ok=True)
    config.reports_dir.mkdir(parents=True, exist_ok=True)
    outputs = {
        "coefficients": _to_csv(coefficients, config.t8_dir / COEFFICIENTS_CSV),
        "fits": _to_csv(fits, config.t8_dir / FITS_CSV),
        "diagnostics": _to_csv(diagnostics, config.t8_dir / DIAGNOSTICS_CSV),
        "ph_tests": _to_csv(ph_tests, config.t8_dir / PH_TESTS_CSV),
        "baseline": _to_csv(baseline, config.t8_dir / BASELINE_CSV),
        "quantiles": _to_csv(quantiles, config.t8_dir / QUANTILES_CSV),
        "predictions": _to_csv(predictions, config.t8_dir / PREDICTIONS_CSV),
        "cox_low_history_evolution_comparison": _to_csv(
            cox_scope_comparison,
            config.t8_dir / "t8_cox_low_history_evolution_comparison.csv",
        ),
        "origin_audit": _to_csv(
            predictions[
                [
                    "partition_id",
                    "canonical_invoice_id",
                    "block",
                    "fit_cutoff",
                    "feature_cutoff",
                    "feature_origin_after_fit",
                ]
            ],
            config.t8_dir / "t8_feature_origin_audit.csv",
        ),
        "scores": _to_csv(scores, config.t8_dir / SCORES_CSV),
        "checks": _to_csv(checks, config.t8_dir / CHECKS_CSV),
    }
    outputs["figures"] = _save_figures(
        baseline, coefficients, scores, ph_tests, predictions, config.figures_dir
    )

    cox_status = predictions["cox_P50_status"].astype("string").value_counts()
    observed_dev = int(
        (predictions["event"].eq(1) & predictions["duration_days"].notna()).sum()
    )
    observed_predictions = predictions.loc[
        predictions["event"].eq(1) & predictions["duration_days"].notna()
    ]
    score_summary_rows: list[dict[str, object]] = []
    for method, column in (
        ("B1_GLOBAL_MEDIAN", "B1_delay"),
        ("B3_CLIENT_MEDIAN", "B3_delay"),
        ("COX_P50", "cox_P50"),
        ("KM_P50", "km_P50"),
    ):
        predicted = pd.to_numeric(observed_predictions[column], errors="coerce")
        metrics = delay_metrics(observed_predictions["duration_days"], predicted)
        metrics["method"] = method
        metrics["n_evaluated"] = metrics.pop("n")
        metrics["coverage_observed"] = float(predicted.notna().mean())
        score_summary_rows.append(metrics)
    score_summary = pd.DataFrame(score_summary_rows)

    summary = {
        "run_id": run_id,
        "generated_at": generated_at.isoformat(),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "cox_version": config.cox_version,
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
            "train_legacy_rows": int(train_used["Source"].astype("string").eq("Legacy").sum()),
            "train_pennylane_rows": int(train_used["Source"].astype("string").eq("Pennylane").sum()),
            "dev_eval_rows": int(len(predictions)),
            "dev_eval_observed": observed_dev,
            "feature_origin_violations": origin_violations,
            "test_rows_excluded": int(dataset["block"].astype("string").eq("test").sum()),
            "fit_partitions": int(len(partitions)),
            "eval_partitions": int(predictions["eval_partition_id"].nunique()),
            "n_features": int(len(design_features)),
            "n_cox_coefficients": int(len(coefficients)),
            "cox_p50_estimated": int(cox_status.get(QUANTILE_ESTIMATED, 0)),
            "cox_p50_unavailable": int(cox_status.get(QUANTILE_UNAVAILABLE, 0)),
            "failed_checks": failed_checks,
        },
        "thresholds": {
            "penalty": config.penalty,
            "max_iter": config.max_iter,
            "tolerance": config.tolerance,
            "min_category_count": config.min_category_count,
            "min_train_events": config.min_train_events,
            "ph_alpha": config.ph_alpha,
            "quantiles": list(config.quantiles),
            "confidence_level": config.confidence_level,
        },
        "numeric_features": list(config.numeric_features),
        "categorical_features": list(config.categorical_features),
        "excluded_features": {
            "client_id": "resume par l'historique client ; KM reste l'estimateur client",
            "revenue_sub_category": "tres incomplet (~52% de valeurs nulles en T6)",
            "code_prefix": "parfaitement colineaire avec revenue_category dans les trains T8",
            "forbidden": sorted(T8_FORBIDDEN_FEATURES),
        },
        "cox_p50_status_counts": {
            str(key): int(value) for key, value in cox_status.items()
        },
        "score_summary": score_summary.to_dict("records"),
        "cox_low_history_evolution_comparison": cox_scope_comparison.to_dict("records"),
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
    summary_json = config.t8_dir / SUMMARY_JSON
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
                "n_features",
                "converged",
                "n_iterations",
                "gradient_norm",
                "log_likelihood",
                "condition_number",
            )
            if column in fits.columns
        ],
    ]
    diagnostic_view = diagnostics.loc[
        :,
        [
            column
            for column in (
                "fit_partition_id",
                "max_abs_feature_correlation",
                "n_high_correlations",
                "n_ph_flagged",
                "ph_min_p_value",
                "stability_max_abs_relative_change",
                "stability_sign_agreement",
                "influential_max_abs_standardized_dfbeta",
                "influential_count_above_1",
            )
            if column in diagnostics.columns
        ],
    ]
    markdown = "\n".join(
        [
            "# T8 - Cox penalise",
            "",
            f"- Run : `{run_id}`",
            f"- Version : `{config.cox_version}`",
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
            f"- Features de conception : **{summary['counts']['n_features']:,}**",
            "",
            "## Ajustements et convergence",
            "",
            _md_table(fit_view),
            "## Diagnostics",
            "",
            "Le diagnostic PH est une **correlation de Schoenfeld avec le temps**",
            "(approximation), avec seuil de Bonferroni. Il signale une hypothese a",
            "examiner, pas une validation definitive.",
            "",
            _md_table(diagnostic_view),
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
            "- Le Cox est un modele **poolé** : les indicatrices client sont exclues ;",
            "  le comportement individuel passe par les features d'historique T6.",
            "- `revenue_sub_category` est exclue (tres incomplète) ; ce choix est",
            "  documente et pourra être revise avec une regle metier.",
            "- Les valeurs manquantes numeriques sont imputees par la mediane du train",
            "  et standardisees ; les modalites rares sont regroupees dans `OTHER`.",
            "- Les hazard ratios ne sont **jamais** convertis directement en jours.",
            "- La penalite et les seuils sont fixes avant lecture du test 2026 et ne",
            "  constituent pas une selection finale (T11/T12).",
            "- Le diagnostic PH est approche et ne remplace pas une etude de residuals",
            "  complete ; une violation signale un risque, pas une preuve d'invalidite.",
            "- Cox, Kaplan-Meier et medianes ne sont pas departages ici : aucun modele",
            "  n'est publie ni active en T8.",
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
        "T8 termine: %d ajustements, %d predictions, %d echec(s), %s",
        len(fits),
        len(predictions),
        failed_checks,
        "PASS" if failed_checks == 0 else "FAIL",
    )
    return summary


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="T8 - Cox penalise")
    parser.add_argument(
        "--t6-dataset-csv",
        type=Path,
        default=DEFAULT_T8_CONFIG.t6_dataset_csv_path,
    )
    parser.add_argument("--t8-dir", type=Path, default=DEFAULT_T8_CONFIG.t8_dir)
    parser.add_argument("--reports-dir", type=Path, default=DEFAULT_T8_CONFIG.reports_dir)
    parser.add_argument("--figures-dir", type=Path, default=DEFAULT_T8_CONFIG.figures_dir)
    parser.add_argument("--cox-version", default=DEFAULT_T8_CONFIG.cox_version)
    parser.add_argument("--log-level", default=DEFAULT_T8_CONFIG.log_level)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        config = T8Config(
            t6_dataset_csv_path=args.t6_dataset_csv,
            t8_dir=args.t8_dir,
            reports_dir=args.reports_dir,
            figures_dir=args.figures_dir,
            cox_version=args.cox_version,
            log_level=args.log_level,
        )
    except ConfigError as exc:
        print(f"Configuration invalide: {exc}", file=sys.stderr)
        return 2
    setup_logging(config.reports_dir, config.log_level)
    try:
        summary = run(config)
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        LOGGER.error("T8 interrompu: %s", exc)
        return 1
    return 0 if summary["counts"]["failed_checks"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
