"""Tests T7 - Kaplan-Meier, censure, quantiles et replis hierarchiques."""

from __future__ import annotations

import pandas as pd
import pytest

from opencell_payment.config import ConfigError, T7Config
from opencell_payment.survival_models import (
    GROUP_CATEGORY,
    GROUP_CLIENT,
    GROUP_GLOBAL,
    QUANTILE_ESTIMATED,
    QUANTILE_INSUFFICIENT_SUPPORT,
    QUANTILE_NOT_REACHED,
    QUANTILE_UNAVAILABLE,
    SOURCE_UNAVAILABLE,
    fit_hierarchical_km,
    fit_kaplan_meier,
    predict_km_quantiles,
)


def test_km_curve_preserves_censoring_and_identified_quantiles() -> None:
    fit = fit_kaplan_meier(
        [1, 2, 2, 3, 4],
        [1, 0, 1, 1, 0],
        min_observations=1,
        min_events=1,
    )

    assert fit.n_observations == 5
    assert fit.n_events == 3
    assert fit.n_censored == 2
    assert fit.max_support_days == 4.0
    assert fit.times == (0.0, 1.0, 2.0, 3.0, 4.0)
    assert fit.censored == (0, 0, 1, 0, 1)
    assert fit.survival[0] == pytest.approx(1.0)
    assert fit.survival[1] == pytest.approx(0.8)
    assert fit.survival[2] == pytest.approx(0.6)
    assert fit.survival[3] == pytest.approx(0.3)
    assert fit.survival[4] == pytest.approx(0.3)
    assert fit.quantile_value(0.10) == pytest.approx(1.0)
    assert fit.quantile_value(0.50) == pytest.approx(3.0)
    assert fit.quantile_value(0.90) is None
    assert fit.quantile_status(0.90) == QUANTILE_NOT_REACHED
    for lower, survival, upper in zip(fit.ci_lower, fit.survival, fit.ci_upper):
        assert 0.0 <= lower <= survival <= upper <= 1.0


def test_km_quantile_is_not_extrapolated_after_censoring() -> None:
    fit = fit_kaplan_meier(
        [1, 2, 3, 4, 5],
        [1, 1, 1, 0, 0],
        min_observations=1,
        min_events=1,
    )
    assert fit.quantile_value(0.50) == pytest.approx(3.0)
    assert fit.quantile_value(0.90) is None
    assert fit.quantile_status(0.90) == QUANTILE_NOT_REACHED


def test_km_insufficient_support_leaves_quantiles_unavailable() -> None:
    fit = fit_kaplan_meier(
        [10, 20, 30],
        [1, 1, 1],
        min_observations=5,
        min_events=5,
    )
    assert not fit.support_ok
    assert fit.support_reason == "INSUFFICIENT_OBSERVATIONS"
    assert all(value is None for value in fit.quantile_values.values())
    assert all(
        status == QUANTILE_INSUFFICIENT_SUPPORT
        for status in fit.quantile_statuses.values()
    )


def test_km_rejects_invalid_or_missing_inputs() -> None:
    with pytest.raises(ValueError):
        fit_kaplan_meier([1, 2], [1])
    with pytest.raises(ValueError):
        fit_kaplan_meier([-1, 2], [1, 1])
    with pytest.raises(ValueError):
        fit_kaplan_meier([1, 2], [1, 2])
    with pytest.raises(ValueError):
        fit_kaplan_meier([1, None], [1, 0])


def _hierarchy_train() -> pd.DataFrame:
    rows: list[dict[str, object]] = []
    for client, category, duration, event in [
        *[("CL-A", "License", 10, 1) for _ in range(5)],
        *[("CL-B", "Services", 30, 1) for _ in range(4)],
        *[("CL-C", "Other", 50, 1) for _ in range(2)],
    ]:
        rows.append(
            {
                "client_id": client,
                "revenue_category": category,
                "duration_days": float(duration),
                "event": event,
            }
        )
    return pd.DataFrame(rows)


def test_hierarchical_fallback_client_then_category_then_global() -> None:
    train = _hierarchy_train()
    predictor = fit_hierarchical_km(
        train,
        min_global_observations=1,
        min_global_events=1,
        min_category_observations=3,
        min_category_events=2,
        min_client_observations=5,
        min_client_events=4,
    )
    assert predictor.client_fits["CL-A"].support_ok
    assert not predictor.client_fits["CL-B"].support_ok
    assert predictor.category_fits["Services"].support_ok
    assert not predictor.category_fits["Other"].support_ok
    assert predictor.global_fit.support_ok

    frame = pd.DataFrame(
        {
            "client_id": ["CL-A", "CL-B", "CL-C"],
            "revenue_category": ["License", "Services", "Other"],
            "invoice_date": pd.to_datetime(
                ["2025-01-01", "2025-01-01", "2025-01-01"]
            ),
        }
    )
    predictions = predict_km_quantiles(frame, predictor)

    assert predictions.loc[0, "km_P50_source"] == GROUP_CLIENT
    assert predictions.loc[0, "km_P50"] == pytest.approx(10.0)
    assert predictions.loc[1, "km_P50_source"] == GROUP_CATEGORY
    assert predictions.loc[1, "km_P50"] == pytest.approx(30.0)
    assert predictions.loc[2, "km_P50_source"] == GROUP_GLOBAL
    assert predictions.loc[2, "km_P50"] == pytest.approx(30.0)

    assert predictions.loc[0, "km_P50_method"] == "KM_CLIENT"
    assert predictions.loc[1, "km_P50_method"] == "KM_CATEGORY"
    assert predictions.loc[2, "km_P50_method"] == "KM_GLOBAL"
    assert predictions.loc[0, "km_P50_date"] == pd.Timestamp("2025-01-11")
    assert predictions.loc[0, "km_client_n_observations"] == 5
    assert predictions.loc[1, "km_client_n_events"] == 4
    assert predictions.loc[0, "km_category_n_observations"] == 5


def test_prediction_uses_one_coherent_curve_for_all_quantiles() -> None:
    train = pd.DataFrame(
        {
            "client_id": ["CL-A"] * 6,
            "revenue_category": ["License"] * 6,
            "duration_days": [0.0, 1.0, 2.0, 3.0, 4.0, 5.0],
            "event": [1, 1, 1, 1, 1, 1],
        }
    )
    predictor = fit_hierarchical_km(
        train,
        min_global_observations=1,
        min_global_events=1,
        min_category_observations=1,
        min_category_events=1,
        min_client_observations=1,
        min_client_events=1,
    )
    predictions = predict_km_quantiles(
        pd.DataFrame(
            {
                "client_id": ["CL-A"],
                "revenue_category": ["License"],
                "invoice_date": [pd.Timestamp("2025-01-01")],
            }
        ),
        predictor,
    )
    row = predictions.iloc[0]
    assert row["km_P50_source"] == GROUP_CLIENT
    assert row["km_P10"] <= row["km_P50"] <= row["km_P90"]
    assert row["km_P50_status"] == QUANTILE_ESTIMATED


def test_prediction_is_unavailable_when_no_fit_has_p50() -> None:
    train = pd.DataFrame(
        {
            "client_id": ["CL-A"],
            "revenue_category": ["License"],
            "duration_days": [10.0],
            "event": [1],
        }
    )
    predictor = fit_hierarchical_km(
        train,
        min_global_observations=5,
        min_global_events=5,
        min_category_observations=5,
        min_category_events=5,
        min_client_observations=5,
        min_client_events=5,
    )
    predictions = predict_km_quantiles(
        pd.DataFrame(
            {
                "client_id": ["CL-A"],
                "revenue_category": ["License"],
                "invoice_date": [pd.Timestamp("2025-01-01")],
            }
        ),
        predictor,
    )
    row = predictions.iloc[0]
    assert row["km_P50_source"] == SOURCE_UNAVAILABLE
    assert row["km_P50_method"] == SOURCE_UNAVAILABLE
    assert pd.isna(row["km_P50"])
    assert row["km_P50_status"] == QUANTILE_UNAVAILABLE
    assert "INSUFFICIENT" in row["km_P50_reason"]


def test_t7_config_rejects_test_block_and_nonstandard_quantiles() -> None:
    with pytest.raises(ConfigError, match="test"):
        T7Config(development_blocks=("selection", "test"))
    with pytest.raises(ConfigError, match="P10"):
        T7Config(quantiles=(0.50, 0.90))
