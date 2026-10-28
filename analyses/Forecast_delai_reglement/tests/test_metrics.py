"""Tests des métriques de délai T4."""

from __future__ import annotations

import math

import pandas as pd
import pytest

from opencell_payment.metrics import delay_metrics, paired_delay_metrics, relative_mae_gain


class TestDelayMetrics:
    def test_perfect_predictions(self) -> None:
        metrics = delay_metrics(pd.Series([10, 20, 30]), pd.Series([10, 20, 30]))
        assert metrics["n"] == 3
        assert metrics["mae_days"] == 0
        assert metrics["medae_days"] == 0
        assert metrics["rmse_days"] == 0
        assert metrics["bias_days"] == 0

    def test_bias_sign_and_error(self) -> None:
        metrics = delay_metrics(pd.Series([10, 20]), pd.Series([15, 25]))
        assert metrics["mae_days"] == pytest.approx(5.0)
        assert metrics["bias_days"] == pytest.approx(5.0)
        assert metrics["share_within_7_days"] == 1.0

    def test_threshold_shares(self) -> None:
        metrics = delay_metrics(
            pd.Series([10, 10, 10, 10]),
            pd.Series([10, 18, 30, 60]),
        )
        assert metrics["share_within_7_days"] == pytest.approx(0.25)
        assert metrics["share_within_15_days"] == pytest.approx(0.5)
        assert metrics["share_within_30_days"] == pytest.approx(0.75)

    def test_missing_pairs_are_dropped_not_imputed(self) -> None:
        metrics = delay_metrics(
            pd.Series([10, None, 30]),
            pd.Series([12, 20, None]),
        )
        assert metrics["n"] == 1
        assert metrics["mae_days"] == pytest.approx(2.0)

    def test_empty_returns_nan_metrics(self) -> None:
        metrics = delay_metrics(pd.Series([], dtype=float), pd.Series([], dtype=float))
        assert metrics["n"] == 0
        assert math.isnan(metrics["mae_days"])


class TestPairedMetrics:
    def test_common_support(self) -> None:
        frame = pd.DataFrame(
            {
                "actual": [10, 20, 30],
                "a": [11, None, 33],
                "b": [10, 22, None],
            }
        )
        table = paired_delay_metrics(frame, "actual", {"A": "a", "B": "b"})
        assert set(table["method"]) == {"A", "B"}
        assert set(table["n"]) == {1.0}  # une seule ligne commune aux trois colonnes

    def test_relative_gain_positive_when_candidate_better(self) -> None:
        actual = pd.Series([10, 20, 30])
        reference = pd.Series([20, 30, 40])
        candidate = pd.Series([11, 21, 31])
        result = relative_mae_gain(actual, candidate, reference)
        assert result["n"] == 3
        assert result["gain"] == pytest.approx(0.9)
