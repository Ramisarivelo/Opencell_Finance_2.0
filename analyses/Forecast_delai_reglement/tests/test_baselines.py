"""Tests des baselines T4 B0/B1/B2/B3."""

from __future__ import annotations

import math

import pandas as pd
import pytest

from opencell_payment.baselines import (
    BASELINE_B0,
    BASELINE_B1,
    BASELINE_B2,
    BASELINE_B3,
    BASELINE_COLUMNS,
    FALLBACK_CATEGORY,
    FALLBACK_CLIENT,
    FALLBACK_GLOBAL,
    baseline_scores,
    baseline_scores_by_segment,
    build_baseline_predictions,
    client_threshold_sensitivity,
    fallback_level_counts,
    fit_median_baselines,
    paired_baseline_scores,
    predict_median_delay,
    predict_theoretical_delay,
)


def _train() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "event": [1, 1, 1, 1, 1, 1, 1, 0],
            "duration_days": [10, 20, 30, 40, 50, 60, 70, 1000],
            "client_id": ["CL-A", "CL-A", "CL-A", "CL-B", "CL-B", "CL-C", "CL-C", "CL-A"],
            "revenue_category": ["License", "License", "Services", "License", "Services", "License", "Services", "License"],
        }
    )


def _test() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "invoice_date": pd.to_datetime(["2026-01-01", "2026-01-02", "2026-01-03"]),
            "event": [1, 0, 1],
            "duration_days": [12.0, 900.0, 99.0],
            "client_id": ["CL-A", "CL-B", "CL-D"],
            "revenue_category": ["License", "Services", "Services"],
            "date_payment_expected": pd.to_datetime(["2026-01-15", None, "2026-03-01"]),
        }
    )


class TestFitMedianBaselines:
    def test_only_observed_payments_feed_medians(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        assert model.n_train_observed == 7
        # La durée censurée 1000 ne doit pas déplacer la médiane globale.
        assert model.global_median == pytest.approx(40.0)
        assert model.client_medians["CL-A"] == pytest.approx(20.0)
        assert "CL-C" in model.client_medians

    def test_thresholds_remove_small_groups(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=3, min_category_history=10
        )
        assert model.client_medians == {"CL-A": 20.0}
        assert model.category_medians == {}
        assert model.global_median == pytest.approx(40.0)

    def test_negative_observed_duration_is_rejected(self) -> None:
        train = _train()
        train.loc[0, "duration_days"] = -1
        with pytest.raises(ValueError, match="négative"):
            fit_median_baselines(train, min_client_history=1, min_category_history=1)

    def test_no_observed_payment_is_rejected(self) -> None:
        train = _train()
        train["event"] = 0
        with pytest.raises(ValueError, match="aucun paiement observé"):
            fit_median_baselines(train, min_client_history=1, min_category_history=1)

    def test_to_dict_is_serializable_and_traceable(self) -> None:
        model = fit_median_baselines(
            _train(),
            min_client_history=2,
            min_category_history=2,
            fitted_cutoff=pd.Timestamp("2025-12-31"),
        )
        payload = model.to_dict()
        assert payload["fitted_cutoff"] == "2025-12-31"
        assert payload["n_train_observed"] == 7
        assert "CL-A" in payload["client_medians"]


class TestPredictions:
    def test_theoretical_delay_can_be_negative(self) -> None:
        frame = pd.DataFrame(
            {
                "invoice_date": pd.to_datetime(["2026-01-10"]),
                "date_payment_expected": pd.to_datetime(["2026-01-01"]),
            }
        )
        delay = predict_theoretical_delay(frame)
        assert delay.iloc[0] == -9

    def test_b3_fallback_levels_are_explicit(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        delay, level = predict_median_delay(_test(), model, BASELINE_B3)
        assert level.tolist() == [FALLBACK_CLIENT, FALLBACK_CLIENT, FALLBACK_CATEGORY]
        assert delay.tolist() == [20.0, 45.0, 50.0]

    def test_b2_falls_back_to_global_for_unknown_category(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        frame = pd.DataFrame(
            {"client_id": ["CL-A"], "revenue_category": ["Unknown"]}
        )
        delay, level = predict_median_delay(frame, model, BASELINE_B2)
        assert delay.iloc[0] == pytest.approx(model.global_median)
        assert level.iloc[0] == FALLBACK_GLOBAL

    def test_b1_uses_global_median(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        delay, level = predict_median_delay(_test(), model, BASELINE_B1)
        assert delay.tolist() == [40.0, 40.0, 40.0]
        assert level.tolist() == [FALLBACK_GLOBAL] * 3

    def test_build_predictions_keeps_censored_rows_without_actual_delay(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        predictions = build_baseline_predictions(_test(), model)
        assert len(predictions) == 3
        assert pd.isna(predictions.loc[1, "actual_delay"])
        assert predictions.loc[0, "actual_delay"] == 12.0
        for method in BASELINE_COLUMNS:
            assert f"{method}_date" in predictions.columns


class TestScores:
    def test_scores_ignore_censored_actual_delay(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        predictions = build_baseline_predictions(_test(), model)
        scores = baseline_scores(predictions)
        b1 = scores[scores["method"] == BASELINE_B1].iloc[0]
        assert b1["n_evaluated"] == 2
        assert b1["mae_days"] == pytest.approx(43.5)
        assert b1["coverage_all"] == 1.0

    def test_paired_scores_use_common_support(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        predictions = build_baseline_predictions(_test(), model)
        paired = paired_baseline_scores(predictions)
        assert set(paired["n"]) == {2.0}
        assert set(paired["population"]) == {"paired_common_support"}

    def test_by_segment_reports_small_groups_as_unreliable(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        predictions = build_baseline_predictions(_test(), model)
        by_category = baseline_scores_by_segment(
            predictions, "revenue_category", min_observed=2
        )
        assert {"License", "Services"} <= set(by_category["segment"])
        services = by_category[by_category["segment"] == "Services"].iloc[0]
        assert bool(services["reliable"]) is False

    def test_fallback_counts(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        predictions = build_baseline_predictions(_test(), model)
        counts = fallback_level_counts(predictions)
        observed = dict(zip(counts["fallback_level"], counts["n"]))
        assert observed[FALLBACK_CLIENT] == 2
        assert observed[FALLBACK_CATEGORY] == 1

    def test_fallback_counts_on_empty_frame(self) -> None:
        counts = fallback_level_counts(pd.DataFrame(columns=["B3_CLIENT_MEDIAN_fallback"]))
        assert counts.empty
        assert list(counts.columns) == ["fallback_level", "n", "share"]

    def test_client_threshold_sensitivity_never_selects(self) -> None:
        table = client_threshold_sensitivity(
            _train(), _test(), thresholds=(1, 2, 3), min_category_history=2
        )
        assert table["min_client_history"].tolist() == [1, 2, 3]
        assert table["n_clients_eligible"].is_monotonic_decreasing
        assert table["n"].notna().all()

    def test_b0_may_be_unavailable_and_is_tracked(self) -> None:
        model = fit_median_baselines(
            _train(), min_client_history=2, min_category_history=2
        )
        predictions = build_baseline_predictions(_test(), model)
        b0 = baseline_scores(predictions).query("method == @BASELINE_B0").iloc[0]
        assert b0["n_available_observed"] == 2
        assert b0["coverage_observed"] == pytest.approx(1.0)
        assert not math.isnan(b0["mae_days"])
