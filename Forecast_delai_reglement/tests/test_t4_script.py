"""Tests d'intégration du script T4 sur un jeu synthétique."""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path

import pandas as pd
import pytest

import run_baselines_eda as t4_script
from opencell_payment.config import T4Config
from opencell_payment.io import sha256_file

EXPECTED_REPORTS = [
    "t4_delay_summary.csv",
    "t4_delay_buckets.csv",
    "t4_delay_by_category.csv",
    "t4_delay_by_payment_terms.csv",
    "t4_delay_temporal.csv",
    "t4_client_profile.csv",
    "t4_exclusion_rates.csv",
    "t4_baseline_scores.csv",
    "t4_baseline_paired.csv",
    "t4_baseline_by_category.csv",
    "t4_baseline_fallback.csv",
    "t4_client_threshold_sensitivity.csv",
    "t4_validation_checks.csv",
    "t4_baselines_eda_report.md",
    "t4_baselines_eda_report.json",
]

COLUMNS = [
    "Source",
    "TransType",
    "Invoice ID",
    "Scenario",
    "Period",
    "Invoice date",
    "Date paid",
    "Date payment expected",
    "Period start date",
    "Period end date",
    "Billable customer",
    "End customer",
    "Short code",
    "Long code",
    "Project",
    "Revenue category",
    "Revenue sub-category",
    "Payment terms",
    "Payment status",
    "Base Amount Ex VAT",
    "Amount Inc VAT",
]


def _row(
    invoice_id: str,
    invoice_date: datetime,
    *,
    client: str,
    category: str,
    paid: bool,
    delay_days: int = 30,
) -> dict[str, object]:
    paid_date = invoice_date + timedelta(days=delay_days) if paid else None
    period = invoice_date.replace(day=1)
    end = (period + pd.offsets.MonthEnd(0)).to_pydatetime()
    return {
        "Source": "Legacy",
        "TransType": "Invoice",
        "Invoice ID": invoice_id,
        "Scenario": "Sales - Funnel",
        "Period": end,
        "Invoice date": invoice_date,
        "Date paid": paid_date,
        "Date payment expected": invoice_date + timedelta(days=30),
        "Period start date": period,
        "Period end date": end,
        "Billable customer": client,
        "End customer": client,
        "Short code": f"SU{client[:2].upper()}",
        "Long code": f"SU{client[:2].upper()}-FR-B2B",
        "Project": "Retail",
        "Revenue category": category,
        "Revenue sub-category": f"{category} standard",
        "Payment terms": "30_days",
        "Payment status": "Paid" if paid else "False",
        "Base Amount Ex VAT": 1000.0,
        "Amount Inc VAT": 1200.0,
    }


def build_t4_input_frame() -> pd.DataFrame:
    rows: list[dict[str, object]] = []
    train_start = datetime(2023, 1, 1)
    for index in range(10):
        invoice_date = train_start + pd.DateOffset(months=index)
        client = "Client Alpha" if index % 2 == 0 else "Client Beta"
        category = "License" if index % 2 == 0 else "Services"
        rows.append(
            _row(
                f"TRAIN-{index:02d}",
                invoice_date.to_pydatetime(),
                client=client,
                category=category,
                paid=True,
                delay_days=20 + 5 * index,
            )
        )

    rows.extend(
        [
            _row("TEST-01", datetime(2026, 1, 10), client="Client Alpha", category="License", paid=True, delay_days=10),
            _row("TEST-02", datetime(2026, 2, 10), client="Client Beta", category="Services", paid=True, delay_days=40),
            _row("TEST-03", datetime(2026, 3, 10), client="Client Alpha", category="License", paid=True, delay_days=25),
            _row("TEST-04", datetime(2026, 4, 10), client="Client Beta", category="Services", paid=False),
            _row("TEST-05", datetime(2026, 5, 10), client="Client Alpha", category="Services", paid=True, delay_days=5),
            _row("FUTURE-01", datetime(2027, 1, 10), client="Client Alpha", category="License", paid=False),
        ]
    )
    return pd.DataFrame(rows, columns=COLUMNS)


@pytest.fixture
def t4_input_csv(tmp_path: Path) -> Path:
    path = tmp_path / "Revenue_database.csv"
    build_t4_input_frame().to_csv(path, index=False, encoding="utf-8")
    return path


@pytest.fixture
def t4_config(tmp_path: Path, t4_input_csv: Path) -> T4Config:
    return T4Config(
        t1_csv_path=t4_input_csv,
        reports_dir=tmp_path / "reports",
        t4_dir=tmp_path / "t4",
        figures_dir=tmp_path / "reports" / "figures",
        cutoff="2026-09",
        train_end="2025-12",
        min_client_history=2,
        min_category_history=2,
        min_group_observed=2,
        client_history_thresholds=(1, 2, 3),
        log_level="WARNING",
    )


def test_run_t4_produces_reports_and_never_models(t4_config: T4Config) -> None:
    report = t4_script.run_t4(t4_config, write_outputs=True)
    assert report["modeling_performed"] is False
    assert report["data_ready"] is False
    assert report["input_unchanged"] is True
    assert report["n_test_scored"] == 5
    assert report["n_test_excluded_states"] == 1
    assert report["n_test_observed"] == 4
    assert report["validation_failures"] == []
    for filename in EXPECTED_REPORTS:
        assert (t4_config.reports_dir / filename).exists(), filename
    assert (t4_config.t4_dir / "t4_baseline_predictions.csv").exists()
    assert (t4_config.t4_dir / "median_baselines.json").exists()
    assert len(list(t4_config.figures_dir.glob("t4_*.png"))) == 6

    payload = json.loads(
        (t4_config.reports_dir / "t4_baselines_eda_report.json").read_text(encoding="utf-8")
    )
    assert payload["protocol"].startswith("T4_exploratory_holdout")
    assert payload["validation_failures"] == []


def test_run_t4_never_modifies_input(t4_config: T4Config) -> None:
    before = sha256_file(t4_config.t1_csv_path)
    t4_script.run_t4(t4_config, write_outputs=True)
    assert sha256_file(t4_config.t1_csv_path) == before


def test_run_t4_predictions_are_anonymized_and_observed_only(t4_config: T4Config) -> None:
    t4_script.run_t4(t4_config, write_outputs=True)
    predictions = pd.read_csv(t4_config.t4_dir / "t4_baseline_predictions.csv")
    assert len(predictions) == 5
    assert predictions["client_id"].str.startswith("CL-").all()
    assert not {"End customer", "Billable customer"} & set(predictions.columns)
    assert predictions["actual_delay"].notna().sum() == 4
    assert predictions.loc[predictions["event"] == 0, "actual_delay"].isna().all()


def test_run_t4_temporal_split_is_strict(t4_config: T4Config) -> None:
    report = t4_script.run_t4(t4_config, write_outputs=True)
    checks = {row["check"]: row for row in report["validation"]}
    assert checks["temporal_split_strict"]["status"] == "PASS"
    assert checks["train_uses_only_observed_payments"]["status"] == "PASS"
    assert checks["metrics_on_observed_test_only"]["status"] == "PASS"
    assert checks["preliminary_support"]["status"] == "WARN"


def test_missing_input_raises(tmp_path: Path) -> None:
    config = T4Config(
        t1_csv_path=tmp_path / "absent.csv",
        reports_dir=tmp_path / "reports",
        t4_dir=tmp_path / "t4",
        figures_dir=tmp_path / "figures",
        cutoff="2026-09",
        train_end="2025-12",
    )
    with pytest.raises(FileNotFoundError, match="Copie T1 introuvable"):
        t4_script.run_t4(config, write_outputs=False)
