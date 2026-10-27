"""Tests d'intégration du script T2 sur un jeu synthétique."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest

import build_canonical_events as t2_script
from opencell_payment.config import T2Config
from opencell_payment.io import sha256_file

EXPECTED_OUTPUTS = [
    "t2_grain_summary.csv",
    "t2_canonical_invoices.csv",
    "t2_event_summary.csv",
    "t2_event_collisions.csv",
    "t2_event_scenario_invariance.csv",
    "t2_event_row_mapping.csv",
    "t2_identity_summary.csv",
    "t2_canonical_events_report.md",
    "t2_canonical_events_report.json",
]

T2_COLUMNS = [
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
    "Base Amount Ex VAT",
]


def _row(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "Source": "Legacy",
        "TransType": "Invoice",
        "Invoice ID": "OPEN-F-202601-0001",
        "Scenario": "Sales - Funnel",
        "Period": "2026-01-31",
        "Invoice date": datetime(2026, 1, 1),
        "Date paid": datetime(2026, 2, 5),
        "Date payment expected": datetime(2026, 2, 1),
        "Period start date": datetime(2026, 1, 1),
        "Period end date": datetime(2026, 1, 31),
        "Billable customer": "Alpiq",
        "End customer": "Alpiq",
        "Short code": "SUALQ",
        "Long code": "SUALQ-FR-B2C",
        "Project": "Retail B2C",
        "Revenue category": "License",
        "Revenue sub-category": "License Enterprise SaaS",
        "Base Amount Ex VAT": 2500.0,
    }
    base.update(overrides)
    return base


def build_t2_input_frame() -> pd.DataFrame:
    rows = [
        # Historique multi-lignes
        _row(**{"Period": "2026-01-31"}),
        _row(**{"Period": "2026-02-28"}),
        _row(**{"Period": "2026-01-31", "Scenario": "Board - Forecast"}),
        _row(**{"Period": "2026-02-28", "Scenario": "Board - Forecast"}),
        # Forecast E1 : deux scénarios
        _row(
            **{
                "Source": "Forecast",
                "TransType": "Forecast",
                "Invoice ID": "01/12/2026",
                "Date paid": None,
                "Invoice date": datetime(2026, 12, 1),
                "Period start date": datetime(2026, 12, 1),
                "Period end date": datetime(2026, 12, 31),
                "Period": "2026-12-31",
                "Date payment expected": datetime(2027, 1, 15),
                "Base Amount Ex VAT": 6800.0,
            }
        ),
        _row(
            **{
                "Source": "Forecast",
                "TransType": "Forecast",
                "Invoice ID": "01/12/2026",
                "Scenario": "Board - Forecast",
                "Date paid": None,
                "Invoice date": datetime(2026, 12, 1),
                "Period start date": datetime(2026, 12, 1),
                "Period end date": datetime(2026, 12, 31),
                "Period": "2026-12-31",
                "Date payment expected": datetime(2027, 1, 15),
                "Base Amount Ex VAT": 6800.0,
            }
        ),
        # Forecast identité incomplète
        _row(
            **{
                "Source": "Forecast",
                "TransType": "Forecast",
                "Invoice ID": "01/03/2027",
                "Date paid": None,
                "Long code": None,
                "Invoice date": datetime(2027, 3, 1),
                "Period start date": datetime(2027, 3, 1),
                "Period end date": datetime(2027, 3, 31),
                "Period": "2027-03-31",
            }
        ),
    ]
    return pd.DataFrame(rows, columns=T2_COLUMNS)


@pytest.fixture
def t2_input_csv(tmp_path: Path) -> Path:
    path = tmp_path / "Revenue_database.csv"
    build_t2_input_frame().to_csv(path, index=False, encoding="utf-8")
    return path


@pytest.fixture
def t2_config(tmp_path: Path, t2_input_csv: Path) -> T2Config:
    return T2Config(
        t1_csv_path=t2_input_csv,
        reports_dir=tmp_path / "reports",
        t2_dir=tmp_path / "t2",
    )


def test_run_t2_produces_reports_and_tables(t2_config: T2Config) -> None:
    report = t2_script.run_t2(t2_config, write_outputs=True)
    assert report["modeling_performed"] is False
    assert report["data_ready"] is False
    assert report["input_unchanged"] is True
    assert report["n_canonical_invoices"] == 1
    assert report["n_forecast_events"] == 1
    for filename in EXPECTED_OUTPUTS:
        assert (t2_config.reports_dir / filename).exists(), filename
    assert (t2_config.t2_dir / "canonical_invoices.csv").exists()
    assert (t2_config.t2_dir / "forecast_events.csv").exists()
    assert (t2_config.t2_dir / "event_row_mapping.csv").exists()

    payload = json.loads(
        (t2_config.reports_dir / "t2_canonical_events_report.json").read_text(encoding="utf-8")
    )
    assert payload["modeling_performed"] is False
    assert payload["event_key_status"] == "AUDITED_NOT_CONFIRMED (OD-07)"


def test_run_t2_never_modifies_input(t2_config: T2Config) -> None:
    before = sha256_file(t2_config.t1_csv_path)
    t2_script.run_t2(t2_config, write_outputs=True)
    after = sha256_file(t2_config.t1_csv_path)
    assert before == after


def test_run_t2_maps_every_forecast_row(t2_config: T2Config) -> None:
    report = t2_script.run_t2(t2_config, write_outputs=True)
    mapping = pd.read_csv(t2_config.reports_dir / "t2_event_row_mapping.csv")
    # 3 lignes Forecast dans le jeu synthétique
    assert len(mapping) == 3
    assert mapping["source_row_position"].is_unique
    ok = mapping[mapping["event_key_status"] == "OK"]
    incomplete = mapping[mapping["event_key_status"] == "IDENTITY_INCOMPLETE"]
    assert len(ok) == 2
    assert len(incomplete) == 1
    assert report["n_forecast_events"] == 1


def test_run_t2_canonical_invoice_quality(t2_config: T2Config) -> None:
    t2_script.run_t2(t2_config, write_outputs=True)
    canonical = pd.read_csv(t2_config.reports_dir / "t2_canonical_invoices.csv")
    assert len(canonical) == 1
    assert canonical.iloc[0]["canonical_quality"] == "OK"
    assert int(canonical.iloc[0]["n_rows"]) == 4
    assert int(canonical.iloc[0]["n_scenarios"]) == 2


def test_missing_input_csv_raises(tmp_path: Path) -> None:
    config = T2Config(
        t1_csv_path=tmp_path / "absent.csv",
        reports_dir=tmp_path / "reports",
        t2_dir=tmp_path / "t2",
    )
    with pytest.raises(FileNotFoundError, match="Copie T1 introuvable"):
        t2_script.run_t2(config, write_outputs=False)
