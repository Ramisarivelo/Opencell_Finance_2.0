"""Tests T8 - Cox penalise, quantiles, diagnostics et absence de fuite."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from opencell_payment.config import ConfigError, T8Config
from opencell_payment.survival_models import (
    COX_METHOD,
    COX_PREDICTION_COLUMNS,
    CoxFeatureSpec,
    CoxPHFit,
    fit_cox_ph,
    QUANTILE_ESTIMATED,
    QUANTILE_NOT_REACHED,
    cox_quantile_days,
    cox_survival_from_base,
)


def test_cox_curve_and_median_match_shared_typescript_fixture() -> None:
    repository_root = Path(__file__).resolve().parents[3]
    fixture = json.loads(
        (repository_root / "contracts" / "payment-prediction" / "cox-parity.json").read_text(
            encoding="utf-8"
        )
    )
    assert fixture["syntheticTestData"] is True
    baseline = np.exp(-np.asarray(fixture["baselineCumulativeHazard"], dtype="float64"))

    for index, linear_predictor in enumerate(fixture["linearPredictors"]):
        survival = cox_survival_from_base(baseline, np.asarray([linear_predictor]))[0]
        np.testing.assert_allclose(survival, fixture["expectedSurvival"][index], rtol=0, atol=1e-12)
        median = cox_quantile_days(fixture["timeDays"], survival, fixture["quantile"])
        assert median == fixture["expectedMedianDays"][index]


def _synthetic_cox_frame(n_rows: int = 240) -> pd.DataFrame:
    rng = np.random.default_rng(42)
    group = rng.integers(0, 2, size=n_rows)
    noise = rng.normal(0, 3, size=n_rows)
    duration = np.clip(20.0 + 15.0 * group + noise, 1.0, None)
    event = np.ones(n_rows, dtype=int)
    event[-20:] = 0
    months = pd.date_range("2023-01-01", periods=n_rows, freq="7D")
    return pd.DataFrame(
        {
            "duration_days": duration,
            "event": event,
            "invoice_date": months,
            "x": group.astype(float),
            "cat": np.where(np.arange(n_rows) % 2 == 0, "A", "B"),
        }
    )


def _spec() -> CoxFeatureSpec:
    return CoxFeatureSpec(
        numeric_columns=("x",),
        categorical_columns=("cat",),
        min_category_count=1,
    )


def test_cox_converges_and_direction_is_coherent() -> None:
    frame = _synthetic_cox_frame()
    fit = fit_cox_ph(frame, feature_spec=_spec(), penalty=0.1)

    assert isinstance(fit, CoxPHFit)
    assert fit.converged
    assert fit.n_observations == len(frame)
    assert fit.n_events == int(frame["event"].sum())
    assert fit.n_censored == int((frame["event"] == 0).sum())
    x_position = fit.feature_names.index("x")
    # Un x plus eleve allonge le delai, donc reduit le hazard.
    assert fit.beta[x_position] < 0
    assert np.all(np.isfinite(fit.standard_errors))
    assert fit.condition_number > 0


def test_cox_quantiles_are_monotonic_and_dated_from_invoice() -> None:
    frame = _synthetic_cox_frame()
    fit = fit_cox_ph(frame, feature_spec=_spec(), penalty=0.1)
    evaluation = pd.DataFrame(
        {
            "x": [0.0, 1.0, 0.0],
            "cat": ["A", "B", "C"],
            "invoice_date": pd.to_datetime(["2025-01-01", "2025-01-01", "2025-01-01"]),
        }
    )
    predictions = fit.predict_quantiles(evaluation, quantiles=(0.10, 0.50, 0.90))

    assert set(COX_PREDICTION_COLUMNS).issubset(predictions.columns)
    for _, row in predictions.iterrows():
        if pd.notna(row["cox_P10"]) and pd.notna(row["cox_P90"]):
            assert row["cox_P10"] <= row["cox_P50"] <= row["cox_P90"]
            assert row["cox_P50_date"] == pd.Timestamp("2025-01-01") + pd.Timedelta(
                days=int(round(float(row["cox_P50"])))
            )
        assert row["cox_P50_method"] == COX_METHOD
        assert row["cox_n_features"] >= 2


def test_cox_leaves_unreached_quantile_empty() -> None:
    frame = pd.DataFrame(
        {
            "duration_days": [1.0, 2.0, 3.0, 4.0],
            "event": [1, 1, 1, 0],
            "invoice_date": pd.to_datetime(["2025-01-01"] * 4),
            "x": [0.0, 1.0, 0.0, 1.0],
        }
    )
    fit = fit_cox_ph(frame, feature_spec=CoxFeatureSpec(numeric_columns=("x",), categorical_columns=()))
    predictions = fit.predict_quantiles(
        frame.head(1), quantiles=(0.50, 0.90)
    )
    row = predictions.iloc[0]
    assert pd.notna(row["cox_P50"])
    assert row["cox_P50_status"] == QUANTILE_ESTIMATED
    assert pd.isna(row["cox_P90"])
    assert row["cox_P90_status"] == QUANTILE_NOT_REACHED
    assert pd.isna(row["cox_P90_date"])


def test_cox_diagnostics_and_stability_are_reported() -> None:
    frame = _synthetic_cox_frame()
    fit = fit_cox_ph(frame, feature_spec=_spec(), penalty=0.1)

    summary = fit.summary()
    assert summary["stability_status"] == "COMPUTED"
    assert summary["stability_max_abs_relative_change"] is not None
    assert summary["n_ph_flagged"] >= 0
    assert len(fit.ph_pvalues) == len(fit.feature_names)
    assert len(fit.baseline_times) == len(fit.baseline_cumulative_hazard)
    assert np.all(np.diff(fit.baseline_cumulative_hazard) >= 0)
    coefficients = fit.coefficient_frame()
    assert len(coefficients) == len(fit.feature_names)
    assert {"beta", "hazard_ratio", "ph_p_value"}.issubset(coefficients.columns)


def test_cox_design_handles_missing_and_unseen_categories() -> None:
    frame = _synthetic_cox_frame(80)
    frame.loc[0, "x"] = np.nan
    frame.loc[1, "cat"] = None
    fit = fit_cox_ph(frame, feature_spec=_spec(), penalty=0.1)
    evaluation = pd.DataFrame(
        {
            "x": [np.nan, 2.0],
            "cat": ["NEVER_SEEN", None],
            "invoice_date": pd.to_datetime(["2025-01-01", "2025-01-01"]),
        }
    )
    design_matrix = fit.design.transform(evaluation)
    assert design_matrix.shape[0] == 2
    assert np.all(np.isfinite(design_matrix))
    predictions = fit.predict_quantiles(evaluation, quantiles=(0.50,))
    assert predictions["cox_P50"].notna().any()
    assert predictions["cox_P50_status"].isin(
        [QUANTILE_ESTIMATED, QUANTILE_NOT_REACHED]
    ).all()


def test_cox_rejects_missing_or_negative_targets() -> None:
    frame = _synthetic_cox_frame(20)
    broken = frame.copy()
    broken.loc[0, "duration_days"] = -1
    with pytest.raises(ValueError, match="negative"):
        fit_cox_ph(broken, feature_spec=_spec())

    broken = frame.copy()
    broken.loc[0, "event"] = 2
    with pytest.raises(ValueError, match="event"):
        fit_cox_ph(broken, feature_spec=_spec())

    censored = frame.copy()
    censored["event"] = 0
    with pytest.raises(ValueError, match="aucun evenement"):
        fit_cox_ph(censored, feature_spec=_spec())


def test_t8_config_rejects_test_block_and_forbidden_features() -> None:
    with pytest.raises(ConfigError, match="test"):
        T8Config(development_blocks=("selection", "test"))
    with pytest.raises(ConfigError, match="interdites"):
        T8Config(numeric_features=("duration_days",), categorical_features=())
    with pytest.raises(ConfigError, match="penalty"):
        T8Config(penalty=-1.0)
