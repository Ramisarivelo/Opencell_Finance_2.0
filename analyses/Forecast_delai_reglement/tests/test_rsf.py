"""Tests T9 - Random Survival Forest challenger, quantiles et absence de fuite."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from opencell_payment.config import ConfigError, T9Config
from opencell_payment.rsf import (
    RSF_METHOD,
    RSF_NO_TREES,
    RSF_PREDICTION_COLUMNS,
    RSFFeatureSpec,
    RSFFit,
    fit_rsf,
)
from opencell_payment.survival_models import (
    QUANTILE_ESTIMATED,
    QUANTILE_NOT_REACHED,
)
from run_rsf import run


def _synthetic_rsf_frame(n_rows: int = 180) -> pd.DataFrame:
    rng = np.random.default_rng(7)
    group = rng.integers(0, 2, size=n_rows)
    noise = rng.normal(0, 4, size=n_rows)
    duration = np.clip(25.0 + 12.0 * group + noise, 1.0, None)
    event = np.ones(n_rows, dtype=int)
    event[-18:] = 0
    return pd.DataFrame(
        {
            "duration_days": duration,
            "event": event,
            "invoice_date": pd.date_range("2024-01-01", periods=n_rows, freq="2D"),
            "x": group.astype(float),
            "cat": np.where(np.arange(n_rows) % 2 == 0, "A", "B"),
        }
    )


def _spec() -> RSFFeatureSpec:
    return RSFFeatureSpec(
        numeric_columns=("x",),
        categorical_columns=("cat",),
        min_category_count=1,
    )


def _fit(frame: pd.DataFrame, **overrides: object) -> RSFFit:
    params: dict[str, object] = {
        "feature_spec": _spec(),
        "n_trees": 8,
        "max_depth": 4,
        "min_leaf": 10,
        "min_node_events": 2,
        "max_features": 2,
        "n_split_points": 4,
        "random_seed": 123,
    }
    params.update(overrides)
    return fit_rsf(frame, **params)


def test_rsf_fit_and_quantiles_are_coherent() -> None:
    frame = _synthetic_rsf_frame()
    fit = _fit(frame)

    assert isinstance(fit, RSFFit)
    assert fit.n_trees == 8
    assert fit.n_observations == len(frame)
    assert fit.n_events == int(frame["event"].sum())
    assert fit.n_censored == int((frame["event"] == 0).sum())
    assert fit.max_support_days == float(frame.loc[frame["event"] == 1, "duration_days"].max())

    predictions = fit.predict_quantiles(frame.head(6), quantiles=(0.10, 0.50, 0.90))
    assert set(RSF_PREDICTION_COLUMNS).issubset(predictions.columns)
    for _, row in predictions.iterrows():
        if pd.notna(row["rsf_P10"]) and pd.notna(row["rsf_P90"]):
            assert row["rsf_P10"] <= row["rsf_P50"] <= row["rsf_P90"]
        if pd.notna(row["rsf_P50"]):
            assert row["rsf_P50_date"] == pd.Timestamp(row["invoice_date"]) + pd.Timedelta(
                days=int(round(float(row["rsf_P50"])))
            )
            assert row["rsf_P50_method"] == RSF_METHOD
            assert row["rsf_P50_source"] == "RSF"
            assert row["rsf_P50_status"] == QUANTILE_ESTIMATED
        assert row["rsf_n_trees"] == 8
        assert row["rsf_n_features"] >= 2


def test_rsf_quantiles_are_monotonic_reproducible_and_bounded() -> None:
    frame = _synthetic_rsf_frame()
    first = _fit(frame).predict_quantiles(frame.head(20), quantiles=(0.10, 0.50, 0.90))
    second = _fit(frame).predict_quantiles(frame.head(20), quantiles=(0.10, 0.50, 0.90))

    for column in ("rsf_P10", "rsf_P50", "rsf_P90"):
        assert np.allclose(
            first[column].to_numpy(dtype="float64"),
            second[column].to_numpy(dtype="float64"),
            equal_nan=True,
        )
        assert first[column].le(first["rsf_max_support_days"] + 1e-9).all()


def test_rsf_leaves_unreached_quantile_empty() -> None:
    n_events = 60
    n_censored = 40
    frame = pd.DataFrame(
        {
            "duration_days": [float(value) for value in range(1, n_events + 1)]
            + [200.0] * n_censored,
            "event": [1] * n_events + [0] * n_censored,
            "invoice_date": pd.to_datetime(["2025-01-01"] * (n_events + n_censored)),
            "x": np.linspace(0.0, 1.0, n_events + n_censored),
        }
    )
    fit = fit_rsf(
        frame,
        feature_spec=RSFFeatureSpec(numeric_columns=("x",), categorical_columns=()),
        n_trees=1,
        max_depth=1,
        min_leaf=1000,
        min_node_events=1,
        max_features=1,
        n_split_points=1,
    )
    predictions = fit.predict_quantiles(frame.head(1), quantiles=(0.50, 0.90))
    row = predictions.iloc[0]
    assert pd.notna(row["rsf_P50"])
    assert row["rsf_P50_status"] == QUANTILE_ESTIMATED
    assert pd.isna(row["rsf_P90"])
    assert row["rsf_P90_status"] == QUANTILE_NOT_REACHED
    assert pd.isna(row["rsf_P90_date"])


def test_rsf_without_trees_returns_explicit_unavailable_status() -> None:
    frame = _synthetic_rsf_frame()
    fit = fit_rsf(frame, feature_spec=_spec(), n_trees=1, max_depth=2, min_leaf=20)
    empty = RSFFit(
        design=fit.design,
        trees=(),
        event_grid=fit.event_grid,
        n_observations=fit.n_observations,
        n_events=fit.n_events,
        n_censored=fit.n_censored,
        n_trees_requested=0,
        max_depth=fit.max_depth,
        min_leaf=fit.min_leaf,
        min_node_events=fit.min_node_events,
        max_features=fit.max_features,
        n_split_points=fit.n_split_points,
        random_seed=fit.random_seed,
        fit_seconds=0.0,
    )
    predictions = empty.predict_quantiles(frame.head(2), quantiles=(0.50,))
    assert predictions["rsf_P50"].isna().all()
    assert (predictions["rsf_P50_status"] == RSF_NO_TREES).all()
    assert (predictions["rsf_P50_date"].isna()).all()


def test_rsf_design_handles_missing_and_unseen_categories() -> None:
    frame = _synthetic_rsf_frame(80)
    frame.loc[0, "x"] = np.nan
    frame.loc[1, "cat"] = None
    fit = _fit(frame)
    evaluation = pd.DataFrame(
        {
            "x": [np.nan, 2.0],
            "cat": ["NEVER_SEEN", None],
            "invoice_date": pd.to_datetime(["2025-01-01", "2025-01-01"]),
        }
    )
    matrix = fit.design.transform(evaluation)
    assert matrix.shape[0] == 2
    assert np.all(np.isfinite(matrix))
    predictions = fit.predict_quantiles(evaluation, quantiles=(0.50,))
    assert predictions["rsf_P50"].notna().any()
    assert predictions["rsf_P50_status"].isin(
        [QUANTILE_ESTIMATED, QUANTILE_NOT_REACHED]
    ).all()


def test_rsf_rejects_invalid_targets_and_parameters() -> None:
    frame = _synthetic_rsf_frame(40)
    broken = frame.copy()
    broken.loc[0, "duration_days"] = -1
    with pytest.raises(ValueError, match="negative"):
        _fit(broken)

    broken = frame.copy()
    broken.loc[0, "event"] = 2
    with pytest.raises(ValueError, match="event"):
        _fit(broken)

    censored = frame.copy()
    censored["event"] = 0
    with pytest.raises(ValueError, match="aucun evenement"):
        _fit(censored)

    with pytest.raises(ValueError, match="n_trees"):
        _fit(frame, n_trees=0)
    with pytest.raises(ValueError, match="min_leaf"):
        _fit(frame, min_leaf=1)
    with pytest.raises(ValueError, match="min_node_events"):
        _fit(frame, min_node_events=20, min_leaf=10)


def test_rsf_spec_rejects_forbidden_features() -> None:
    with pytest.raises(ValueError, match="interdites"):
        RSFFeatureSpec(
            numeric_columns=("duration_days",),
            categorical_columns=(),
            forbidden_columns=frozenset({"duration_days"}),
        )
    with pytest.raises(ValueError, match="aucune feature"):
        RSFFeatureSpec(numeric_columns=(), categorical_columns=())


def test_t9_config_rejects_test_block_forbidden_features_and_bad_params() -> None:
    with pytest.raises(ConfigError, match="test"):
        T9Config(development_blocks=("selection", "test"))
    with pytest.raises(ConfigError, match="interdites"):
        T9Config(numeric_features=("duration_days",), categorical_features=())
    with pytest.raises(ConfigError, match="n_trees"):
        T9Config(n_trees=0)
    with pytest.raises(ConfigError, match="min_node_events"):
        T9Config(min_leaf=10, min_node_events=20)


def _row(
    *,
    partition_id: str,
    block: str,
    fold_id: str,
    role: str,
    cutoff: str,
    invoice_date: str,
    duration: float,
    event: int,
    client_id: str,
    category: str,
    invoice_id: str,
    x: float,
    cat: str,
    source: str = "Opencell",
) -> dict[str, object]:
    return {
        "partition_id": partition_id,
        "block": block,
        "fold_id": fold_id,
        "role": role,
        "cutoff_date": cutoff,
        "canonical_invoice_id": invoice_id,
        "Source": source,
        "invoice_date": invoice_date,
        "duration_days": duration,
        "event": event,
        "model_eligible": "True",
        "client_id": client_id,
        "revenue_category": category,
        "x": x,
        "cat": cat,
    }


def _synthetic_t6() -> pd.DataFrame:
    rows: list[dict[str, object]] = []
    for index, (duration, event) in enumerate(
        [(10, 1), (12, 1), (14, 1), (16, 1), (18, 1), (20, 1), (22, 0), (24, 1)]
    ):
        rows.append(
            _row(
                partition_id="S1_TRAIN",
                block="selection",
                fold_id="S1",
                role="train",
                cutoff="2024-12-31",
                invoice_date=f"2024-0{1 + index}-01",
                duration=duration,
                event=event,
                client_id="CL-A",
                category="License",
                invoice_id=f"S1-T-{index}",
                x=float(index % 2),
                cat="A" if index % 2 == 0 else "B",
            )
        )
    for index, duration in enumerate([30, 31, 32, 33, 34, 35, 36, 37]):
        rows.append(
            _row(
                partition_id="S1_TRAIN",
                block="selection",
                fold_id="S1",
                role="train",
                cutoff="2024-12-31",
                invoice_date="2024-03-01",
                duration=duration,
                event=1,
                client_id="CL-B",
                category="Services",
                invoice_id=f"S1-B-{index}",
                x=float(index % 2),
                cat="A" if index % 2 == 0 else "B",
            )
        )
    for index, (duration, event) in enumerate([(11, 1), (13, 1), (15, 0), (17, 1)]):
        rows.append(
            _row(
                partition_id="S1_VAL",
                block="selection",
                fold_id="S1",
                role="validation",
                cutoff="2024-12-31",
                invoice_date="2025-01-01",
                duration=duration,
                event=event,
                client_id="CL-A",
                category="License",
                invoice_id=f"S1-V-{index}",
                x=float(index % 2),
                cat="A" if index % 2 == 0 else "B",
            )
        )
    for index, (duration, event) in enumerate(
        [(5, 1), (10, 1), (15, 1), (20, 1), (25, 1), (30, 1), (35, 0), (40, 1), (45, 1), (50, 1)]
    ):
        rows.append(
            _row(
                partition_id="CAL_TRAIN",
                block="calibration",
                fold_id="CAL",
                role="train",
                cutoff="2025-12-31",
                invoice_date=f"2025-0{1 + index % 9}-01",
                duration=duration,
                event=event,
                client_id="CL-C",
                category="Other",
                invoice_id=f"CAL-T-{index}",
                x=float(index % 2),
                cat="A" if index % 2 == 0 else "B",
            )
        )
    for index, (duration, event) in enumerate([(12, 1), (24, 1), (36, 0)]):
        rows.append(
            _row(
                partition_id="CAL_VAL",
                block="calibration",
                fold_id="CAL",
                role="calibration",
                cutoff="2025-12-31",
                invoice_date="2026-01-01",
                duration=duration,
                event=event,
                client_id="CL-C",
                category="Other",
                invoice_id=f"CAL-V-{index}",
                x=float(index % 2),
                cat="A" if index % 2 == 0 else "B",
            )
        )
    for index in range(4):
        rows.append(
            _row(
                partition_id="TEST_TRAIN",
                block="test",
                fold_id="TEST",
                role="train",
                cutoff="2026-09-30",
                invoice_date="2026-01-01",
                duration=999,
                event=1,
                client_id="CL-Z",
                category="Other",
                invoice_id=f"TEST-T-{index}",
                x=0.0,
                cat="A",
            )
        )
    for index in range(4):
        rows.append(
            _row(
                partition_id="TEST_FINAL",
                block="test",
                fold_id="TEST",
                role="test",
                cutoff="2026-09-30",
                invoice_date="2026-02-01",
                duration=999,
                event=1,
                client_id="CL-Z",
                category="Other",
                invoice_id=f"TEST-F-{index}",
                x=0.0,
                cat="A",
            )
        )
    return pd.DataFrame(rows)


def test_t9_pipeline_excludes_test_and_writes_all_outputs(tmp_path: Path) -> None:
    dataset_path = tmp_path / "t6_features.csv"
    _synthetic_t6().to_csv(dataset_path, index=False)

    config = T9Config(
        t6_dataset_csv_path=dataset_path,
        t8_predictions_csv_path=tmp_path / "missing_t8.csv",
        t9_dir=tmp_path / "t9",
        reports_dir=tmp_path / "reports",
        figures_dir=tmp_path / "figures",
        numeric_features=("x",),
        categorical_features=("cat",),
        n_trees=5,
        max_depth=3,
        min_leaf=5,
        min_node_events=2,
        max_features=1,
        n_split_points=3,
        min_category_count=1,
        min_train_events=5,
        random_seed=42,
    )
    summary = run(config)

    counts = summary["counts"]
    assert summary["modeling_performed"] is True
    assert summary["final_model_selected"] is False
    assert summary["test_final_evaluated"] is False
    assert counts["failed_checks"] == 0
    assert counts["fit_partitions"] == 2
    assert counts["test_rows_excluded"] == 8
    assert counts["train_censored"] >= 1
    assert counts["n_trees_built"] == 10
    assert len(summary["checks"]) == 13

    predictions = pd.read_csv(config.t9_dir / "t9_rsf_predictions_dev.csv")
    assert not predictions.empty
    assert set(predictions["block"]) == {"selection", "calibration"}
    assert not predictions["block"].eq("test").any()
    assert predictions["rsf_P50_source"].isin(["RSF", "UNAVAILABLE"]).all()
    assert (config.t9_dir / "t9_rsf_fits.csv").exists()
    assert (config.t9_dir / "t9_rsf_trees.csv").exists()
    assert (config.t9_dir / "t9_rsf_importance.csv").exists()
    assert (config.t9_dir / "t9_rsf_scores_dev.csv").exists()
    assert (config.t9_dir / "t9_rsf_checks.csv").exists()
    assert (config.t9_dir / "t9_summary.json").exists()
    assert (config.reports_dir / "t9_rsf_report.md").exists()
    assert (config.reports_dir / "t9_rsf_report.json").exists()
    assert (config.figures_dir / "t9_rsf_scores.png").exists()
