"""Tests des tables et figures EDA T4."""

from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest

from opencell_payment.eda import (
    client_profile_table,
    delay_bucket_table,
    delay_overall_summary,
    exclusion_rate_table,
    figure_paths,
    group_delay_summary,
    plot_censoring_by_category,
    plot_client_dispersion,
    plot_delay_buckets,
    plot_delay_by_category,
    plot_delay_histogram,
    temporal_delay_summary,
)

CUTOFF = pd.Timestamp("2026-09-30")


def _targets() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "target_state": [
                "CANDIDATE",
                "CANDIDATE",
                "CANDIDATE",
                "CANDIDATE",
                "CANDIDATE",
                "CENSORED",
                "CENSORED",
                "REVIEW",
                "EXCLUDED_LABEL",
            ],
            "event": [1, 1, 1, 1, 1, 0, 0, None, None],
            "duration_days": [0.0, 10.0, 16.0, 45.0, 400.0, 30.0, 60.0, None, None],
            "invoice_date": pd.to_datetime(
                [
                    "2026-01-01",
                    "2026-01-15",
                    "2026-02-01",
                    "2026-04-01",
                    "2026-05-01",
                    "2026-06-01",
                    "2026-07-01",
                    "2026-08-01",
                    "2026-09-01",
                ]
            ),
            "client_id": ["CL-A", "CL-A", "CL-B", "CL-B", "CL-A", "CL-B", "CL-A", "CL-C", "CL-C"],
            "revenue_category": [
                "License",
                "License",
                "Services",
                "Services",
                "License",
                "Services",
                "License",
                "License",
                "Services",
            ],
            "payment_terms": ["30_days"] * 9,
            "Source": ["Legacy"] * 5 + ["Pennylane"] * 4,
        }
    )


class TestTables:
    def test_overall_summary_uses_labeled_invoices_only(self) -> None:
        summary = delay_overall_summary(_targets()).iloc[0]
        assert summary["n_labeled"] == 7
        assert summary["n_observed"] == 5
        assert summary["n_censored"] == 2
        assert summary["censoring_rate"] == pytest.approx(2 / 7)
        assert summary["median_days"] == pytest.approx(16.0)

    def test_bucket_table_covers_all_observed_without_loss(self) -> None:
        table = delay_bucket_table(_targets())
        assert table["n"].sum() == 5
        assert table["share"].sum() == pytest.approx(1.0)
        assert table.iloc[0]["bucket"] == "0-15"
        assert table.iloc[-1]["bucket"] == ">180"

    def test_group_summary_reports_counts_and_reliability(self) -> None:
        table = group_delay_summary(_targets(), ["revenue_category"], min_observed=3)
        by_category = table.set_index("revenue_category")
        assert by_category.loc["License", "n_observed"] == 3
        assert by_category.loc["Services", "n_observed"] == 2
        assert bool(by_category.loc["License", "reliable"]) is True
        assert bool(by_category.loc["Services", "reliable"]) is False

    def test_temporal_summary_per_period(self) -> None:
        table = temporal_delay_summary(_targets())
        assert table["period"].tolist() == ["2026Q1", "2026Q2", "2026Q3"]
        assert table.loc[table["period"] == "2026Q3", "n_censored"].iloc[0] == 1

    def test_client_profile_is_pseudonymized_and_recent(self) -> None:
        profiles = client_profile_table(_targets(), CUTOFF, min_observed=2)
        assert set(profiles["client_id"]) == {"CL-A", "CL-B"}
        client_a = profiles.set_index("client_id").loc["CL-A"]
        assert client_a["n_observed"] == 3
        assert client_a["n_censored"] == 1
        assert client_a["last_invoice_date"] == "2026-07-01"
        assert client_a["recency_days"] == 91
        assert bool(client_a["reliable"]) is True

    def test_exclusion_rates_include_all_states(self) -> None:
        table = exclusion_rate_table(_targets())
        overall = table[table["dimension"] == "ALL"].set_index("target_state")
        assert set(overall.index) == {"CANDIDATE", "CENSORED", "REVIEW", "EXCLUDED_LABEL"}
        assert overall.loc["REVIEW", "n"] == 1
        assert overall.loc["CANDIDATE", "share_within_value"] == pytest.approx(5 / 9)
        assert "Source" in set(table["dimension"])

    def test_negative_observed_duration_is_rejected(self) -> None:
        frame = _targets()
        frame.loc[0, "duration_days"] = -1
        with pytest.raises(ValueError, match="négative"):
            delay_overall_summary(frame)


class TestFigures:
    def test_all_figures_are_written_and_non_empty(self, tmp_path: Path) -> None:
        frame = _targets()
        paths = figure_paths(tmp_path)
        group = group_delay_summary(frame, ["revenue_category"], min_observed=1)
        profiles = client_profile_table(frame, CUTOFF, min_observed=1)
        written = [
            plot_delay_histogram(frame, paths["delay_histogram"]),
            plot_delay_buckets(delay_bucket_table(frame), paths["delay_buckets"]),
            plot_delay_by_category(group, paths["delay_by_category"]),
            plot_censoring_by_category(group, paths["censoring_by_category"]),
            plot_delay_histogram(frame, paths["temporal_trend"]),
            plot_client_dispersion(profiles, paths["client_dispersion"]),
        ]
        for path in written:
            assert path.exists()
            assert path.stat().st_size > 0

    def test_empty_inputs_still_produce_placeholder_figures(self, tmp_path: Path) -> None:
        empty = _targets().iloc[0:0]
        paths = figure_paths(tmp_path)
        assert plot_delay_histogram(empty, paths["delay_histogram"]).exists()
        assert plot_delay_buckets(delay_bucket_table(empty), paths["delay_buckets"]).exists()
        assert plot_client_dispersion(pd.DataFrame(), paths["client_dispersion"]).exists()
