"""Tests T6 — features as-of, dictionnaire et anti-fuite."""

from __future__ import annotations

import pandas as pd
import pytest

from opencell_payment.config import T6Config
from opencell_payment.features import (
    PRIMARY_FEATURE_COLUMNS,
    assert_no_forbidden_features,
    build_history_features,
    build_static_invoice_features,
    feature_dictionary_frame,
    feature_matrix,
    future_payment_invariance,
)


def _synthetic_t1() -> pd.DataFrame:
    rows = [
        {
            "Source": "Legacy",
            "Invoice ID": "INV-1",
            "TransType": "Invoice",
            "End customer": "Acme",
            "Billable customer": "Acme",
            "Revenue category": "License",
            "Revenue sub-category": "License Enterprise SaaS",
            "Payment terms": "30 days",
            "Long code": "SUACME-FR",
            "Project": "Alpha",
            "Date payment expected": pd.NaT,
        },
        {
            "Source": "Legacy",
            "Invoice ID": "INV-CONFLICT",
            "TransType": "Invoice",
            "End customer": "Acme",
            "Billable customer": "Acme",
            "Revenue category": "License",
            "Revenue sub-category": "License Enterprise SaaS",
            "Payment terms": "30 days",
            "Long code": "SUACME-FR",
            "Project": "Alpha",
            "Date payment expected": pd.NaT,
        },
        {
            "Source": "Legacy",
            "Invoice ID": "INV-CONFLICT",
            "TransType": "Invoice",
            "End customer": "Beta",
            "Billable customer": "Beta",
            "Revenue category": "Services",
            "Revenue sub-category": "Professional services",
            "Payment terms": "60 days",
            "Long code": "PSBETA-FR",
            "Project": "Beta project",
            "Date payment expected": pd.NaT,
        },
        {
            "Source": "Legacy",
            "Invoice ID": "INV-2",
            "TransType": "Invoice",
            "End customer": "Beta",
            "Billable customer": "Beta",
            "Revenue category": "Professional services",
            "Revenue sub-category": "Professional services",
            "Payment terms": "60 days",
            "Long code": "PSBETA-FR",
            "Project": "Beta project",
            "Date payment expected": pd.NaT,
        },
    ]
    return pd.DataFrame(rows)


def _invoice_history_base() -> pd.DataFrame:
    return pd.DataFrame(
        [
            {
                "canonical_invoice_id": "A1",
                "client_id": "CL-A",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-01-01"),
                "date_paid": pd.Timestamp("2024-01-31"),
            },
            {
                "canonical_invoice_id": "A0",
                "client_id": "CL-A",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-02-15"),
                "date_paid": pd.NaT,
            },
            {
                "canonical_invoice_id": "A2",
                "client_id": "CL-A",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-03-01"),
                "date_paid": pd.Timestamp("2024-03-20"),
            },
            {
                "canonical_invoice_id": "A3",
                "client_id": "CL-A",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-04-01"),
                "date_paid": pd.Timestamp("2024-04-10"),
            },
            {
                "canonical_invoice_id": "B1",
                "client_id": "CL-B",
                "revenue_category": "Services",
                "invoice_date": pd.Timestamp("2024-03-01"),
                "date_paid": pd.Timestamp("2024-04-01"),
            },
            {
                "canonical_invoice_id": "C1",
                "client_id": "CL-C",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-02-01"),
                "date_paid": pd.NaT,
            },
        ]
    )


def test_static_features_detect_conflicts_and_code_prefix() -> None:
    static = build_static_invoice_features(_synthetic_t1()).set_index("Invoice ID")

    conflict = static.loc["INV-CONFLICT"]
    assert conflict["client_conflict"]
    assert pd.isna(conflict["client_id"])
    assert conflict["revenue_category"] == "REVIEW_CONFLICT"
    assert conflict["code_prefix"] == "REVIEW_CONFLICT"
    assert conflict["project"] == "REVIEW_CONFLICT"
    assert conflict["subcategory_conflict"]

    license_invoice = static.loc["INV-1"]
    assert license_invoice["code_prefix"] == "SU"
    assert license_invoice["client_id"].startswith("CL-")
    assert license_invoice["project"] == "Alpha"

    services_invoice = static.loc["INV-2"]
    assert services_invoice["code_prefix"] == "PS"
    assert services_invoice["revenue_category"] == "Professional services"


def test_history_excludes_target_and_uses_only_prior_payments() -> None:
    history = build_history_features(_invoice_history_base()).set_index(
        "canonical_invoice_id"
    )

    target = history.loc["A2"]
    assert target["feature_cutoff"] == pd.Timestamp("2024-02-29")
    assert target["history_available"]
    assert target["client_n_prior_invoices"] == 2
    assert target["client_n_prior_observed"] == 1
    assert target["client_n_prior_open"] == 1
    assert target["client_prior_observed_ratio"] == pytest.approx(0.5)
    assert target["client_prior_median_delay"] == pytest.approx(30.0)
    assert target["client_prior_last_delay"] == pytest.approx(30.0)
    assert target["client_prior_recent_median_delay"] == pytest.approx(30.0)
    assert target["client_prior_delay_trend"] == pytest.approx(0.0)
    assert target["client_prior_n_categories"] == 1
    assert target["client_tenure_days"] == pytest.approx(60.0)
    assert target["category_n_prior_observed"] == 1
    assert target["category_prior_median_delay"] == pytest.approx(30.0)

    later = history.loc["A3"]
    assert later["client_n_prior_invoices"] == 3
    assert later["client_n_prior_observed"] == 2
    assert later["client_prior_median_delay"] == pytest.approx(24.5)
    assert later["client_prior_last_delay"] == pytest.approx(19.0)

    cold_start = history.loc["B1"]
    assert not cold_start["history_available"]
    assert cold_start["client_n_prior_invoices"] == 0
    assert pd.isna(cold_start["client_prior_median_delay"])


def test_history_features_are_capped_at_model_fit_cutoff() -> None:
    invoices = _invoice_history_base().copy()
    invoices.loc[invoices["canonical_invoice_id"].eq("A0"), "date_paid"] = pd.Timestamp(
        "2024-04-15"
    )

    history = build_history_features(
        invoices,
        as_of_date=pd.Timestamp("2024-02-29"),
        target_invoice_ids={"A3"},
    ).set_index("canonical_invoice_id")
    target = history.loc["A3"]

    assert target["feature_cutoff"] == pd.Timestamp("2024-02-29")
    assert target["client_n_prior_invoices"] == 2
    assert target["client_n_prior_observed"] == 1
    assert target["client_n_prior_open"] == 1


def test_payment_after_cutoff_remains_open() -> None:
    invoices = pd.DataFrame(
        [
            {
                "canonical_invoice_id": "D1",
                "client_id": "CL-D",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-01-01"),
                "date_paid": pd.Timestamp("2024-03-15"),
            },
            {
                "canonical_invoice_id": "D2",
                "client_id": "CL-D",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-03-01"),
                "date_paid": pd.NaT,
            },
        ]
    )
    history = build_history_features(invoices).set_index("canonical_invoice_id")
    target = history.loc["D2"]
    assert target["client_n_prior_invoices"] == 1
    assert target["client_n_prior_observed"] == 0
    assert target["client_n_prior_open"] == 1
    assert not target["history_available"]
    assert pd.isna(target["client_prior_last_delay"])


def test_rebuild_evaluation_features_uses_model_cutoff_and_preserves_targets() -> None:
    from opencell_payment.features import rebuild_history_features_as_of

    history_source = _invoice_history_base().copy()
    history_source.loc[
        history_source["canonical_invoice_id"].eq("A0"), "date_paid"
    ] = pd.Timestamp("2024-04-15")
    targets = pd.DataFrame(
        [
            {
                "canonical_invoice_id": "A3",
                "client_id": "CL-A",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-04-01"),
                "duration_days": 9,
                "event": 1,
                "feature_cutoff": pd.Timestamp("2024-03-31"),
                "client_prior_median_delay": 999.0,
            }
        ]
    )

    rebuilt = rebuild_history_features_as_of(
        history_source,
        targets,
        as_of_date=pd.Timestamp("2024-02-29"),
    )
    target = rebuilt.iloc[0]

    assert target["feature_cutoff"] == pd.Timestamp("2024-02-29")
    assert target["client_n_prior_invoices"] == 2
    assert target["client_n_prior_observed"] == 1
    assert target["client_n_prior_open"] == 1
    assert target["client_prior_median_delay"] == pytest.approx(30.0)
    assert target["duration_days"] == 9
    assert target["event"] == 1


def test_rebuild_evaluation_features_rejects_conflicting_history_identity() -> None:
    from opencell_payment.features import rebuild_history_features_as_of

    history_source = pd.concat(
        [
            _invoice_history_base(),
            _invoice_history_base().iloc[[0]].assign(date_paid=pd.Timestamp("2024-02-01")),
        ],
        ignore_index=True,
    )
    targets = pd.DataFrame(
        [
            {
                "canonical_invoice_id": "A3",
                "invoice_date": pd.Timestamp("2024-04-01"),
            }
        ]
    )

    with pytest.raises(ValueError, match="identite historique contradictoire"):
        rebuild_history_features_as_of(
            history_source,
            targets,
            as_of_date=pd.Timestamp("2024-02-29"),
        )


def test_future_payment_change_does_not_change_past_features() -> None:
    same, differences = future_payment_invariance(
        _invoice_history_base(),
        "2024-03-31",
        shift_days=120,
    )
    assert same
    assert differences == 0

    string_dates = _invoice_history_base()
    string_dates["invoice_date"] = string_dates["invoice_date"].dt.strftime("%Y-%m-%d").astype("string")
    string_dates["date_paid"] = string_dates["date_paid"].dt.strftime("%Y-%m-%d").astype("string")
    same, differences = future_payment_invariance(
        string_dates,
        "2024-03-31",
        shift_days=120,
    )
    assert same
    assert differences == 0


def test_prior_invoice_paid_after_pivot_stays_open_for_past_target() -> None:
    invoices = pd.DataFrame(
        [
            {
                "canonical_invoice_id": "E1",
                "client_id": "CL-E",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-01-01"),
                "date_paid": pd.Timestamp("2024-06-01"),
            },
            {
                "canonical_invoice_id": "E2",
                "client_id": "CL-E",
                "revenue_category": "License",
                "invoice_date": pd.Timestamp("2024-03-01"),
                "date_paid": pd.NaT,
            },
        ]
    )
    history = build_history_features(invoices).set_index("canonical_invoice_id")
    target = history.loc["E2"]
    assert target["client_n_prior_invoices"] == 1
    assert target["client_n_prior_observed"] == 0
    assert target["client_n_prior_open"] == 1

    same, differences = future_payment_invariance(invoices, "2024-03-31", shift_days=90)
    assert same
    assert differences == 0


def test_forbidden_columns_are_rejected_from_matrix() -> None:
    with pytest.raises(ValueError):
        assert_no_forbidden_features(["client_id", "date_paid", "duration_days"])

    frame = {column: [1] for column in PRIMARY_FEATURE_COLUMNS}
    frame["duration_days"] = [10]
    frame["event"] = [1]
    frame["model_eligible"] = [True]
    x, y = feature_matrix(pd.DataFrame(frame))
    assert tuple(x.columns) == PRIMARY_FEATURE_COLUMNS
    assert list(y.columns) == ["duration_days", "event"]
    assert "date_paid" not in x.columns


def test_dictionary_covers_primary_features_and_documents_exclusions() -> None:
    dictionary = feature_dictionary_frame().set_index("name")
    for column in PRIMARY_FEATURE_COLUMNS:
        assert column in dictionary.index
        assert bool(dictionary.loc[column, "primary_matrix"])

    assert not bool(dictionary.loc["payment_terms", "primary_matrix"])
    assert not bool(dictionary.loc["payment_terms", "forecast_available"])
    assert not bool(dictionary.loc["date_paid", "primary_matrix"])
    assert dictionary.loc["date_paid", "leakage_risk"] == "cible"


def _synthetic_script_inputs(tmp_path):
    from run_feature_engineering import run as run_t6

    base = _invoice_history_base()
    canonical = pd.DataFrame(
        {
            "canonical_invoice_id": base["canonical_invoice_id"],
            "Source": "Legacy",
            "Invoice ID": base["canonical_invoice_id"],
            "canonical_Invoice date": base["invoice_date"],
            "canonical_Date paid": base["date_paid"],
        }
    )
    t1 = pd.DataFrame(
        {
            "Source": "Legacy",
            "Invoice ID": base["canonical_invoice_id"],
            "TransType": "Invoice",
            "End customer": base["client_id"].str.replace("CL-", "", regex=False),
            "Billable customer": base["client_id"].str.replace("CL-", "", regex=False),
            "Revenue category": base["revenue_category"],
            "Revenue sub-category": "Standard",
            "Payment terms": "30 days",
            "Long code": base["revenue_category"].map(
                {"License": "SUCODE-FR", "Services": "PSCODE-FR"}
            ),
            "Project": "Project",
            "Date payment expected": pd.NaT,
        }
    )
    assignments = pd.DataFrame(
        {
            "partition_id": "selection|S1|train",
            "block": "selection",
            "fold_id": "S1",
            "role": "train",
            "cutoff_date": "2024-12-31",
            "target_id": base["canonical_invoice_id"],
            "canonical_invoice_id": base["canonical_invoice_id"],
            "Source": "Legacy",
            "Invoice ID": base["canonical_invoice_id"],
            "invoice_date": base["invoice_date"],
            "date_paid": base["date_paid"],
            "target_state": base["date_paid"].notna().map(
                {True: "CANDIDATE", False: "CENSORED"}
            ),
            "event": base["date_paid"].notna().astype(int),
            "duration_days": 30.0,
            "target_reason": "SYNTHETIC",
            "model_eligible": True,
        }
    )
    t1_path = tmp_path / "t1.csv"
    canonical_path = tmp_path / "canonical.csv"
    assignments_path = tmp_path / "assignments.csv"
    t1.to_csv(t1_path, index=False)
    canonical.to_csv(canonical_path, index=False)
    assignments.to_csv(assignments_path, index=False)
    config = T6Config(
        t1_csv_path=t1_path,
        canonical_csv_path=canonical_path,
        assignments_csv_path=assignments_path,
        t6_dir=tmp_path / "t6",
        reports_dir=tmp_path / "reports",
        leakage_pivot_date="2024-03-31",
    )
    return run_t6, config


def test_feature_script_outputs_and_checks(tmp_path) -> None:
    run_t6, config = _synthetic_script_inputs(tmp_path)
    payload = run_t6(config)

    assert payload["counts"]["failed_checks"] == 0
    assert payload["modeling_performed"] is False
    assert payload["leakage"]["status"] == "PASS"
    assert (tmp_path / "t6" / "t6_features_by_partition.csv").exists()
    assert (tmp_path / "t6" / "t6_feature_dictionary.csv").exists()
    assert (tmp_path / "t6" / "t6_feature_checks.csv").exists()
    assert (tmp_path / "t6" / "partitions" / "selection_S1_train.csv").exists()
    assert (tmp_path / "reports" / "t6_feature_report.md").exists()
    assert payload["counts"]["dataset_rows"] == 6
    assert payload["counts"]["primary_features"] == len(PRIMARY_FEATURE_COLUMNS)
