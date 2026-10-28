"""Tests d'intégration de l'audit T1 sur un classeur synthétique (guide §22)."""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd
import pytest

import audit_revenue_workbook as audit_script
from opencell_payment.config import AuditConfig
from opencell_payment.io import sha256_file

EXPECTED_OUTPUTS = [
    "sheet_schema.csv",
    "value_frequencies.csv",
    "missingness.csv",
    "status_mapping.csv",
    "duplicate_audit.csv",
    "date_type_checks.csv",
    "source_sheet_comparison.csv",
    "audit_report.md",
    "audit_t1_report.json",
]


@pytest.fixture
def audit_config(tmp_path: Path, synthetic_workbook: Path) -> AuditConfig:
    return AuditConfig(
        source_path=synthetic_workbook,
        reports_dir=tmp_path / "reports",
        t1_dir=tmp_path / "t1",
    )


def test_run_audit_produces_all_reports(audit_config: AuditConfig) -> None:
    report = audit_script.run_audit(audit_config, write_outputs=True)
    assert report["source"]["sha256_unchanged"] is True
    assert report["modeling_performed"] is False
    assert report["data_ready"] is False
    assert report["integrity"]["dropped_rows"] == 0
    assert report["row_counts"] == {"Revenue_database": 11, "Query1": 10}
    for filename in EXPECTED_OUTPUTS:
        assert (audit_config.reports_dir / filename).exists(), filename
    assert (audit_config.reports_dir / "audit_t1_run.log").exists()

    payload = json.loads(
        (audit_config.reports_dir / "audit_t1_report.json").read_text(encoding="utf-8")
    )
    assert payload["source"]["sha256_before"] == payload["source"]["sha256_after"]
    assert payload["modeling_performed"] is False
    assert payload["environment"]["python"]


def test_run_audit_never_writes_source(audit_config: AuditConfig) -> None:
    before = sha256_file(audit_config.source_path)
    audit_script.run_audit(audit_config, write_outputs=True)
    after = sha256_file(audit_config.source_path)
    assert before == after


def test_status_normalization_counts_in_report(audit_config: AuditConfig) -> None:
    report = audit_script.run_audit(audit_config, write_outputs=True)
    summary = report["status_normalization"]["Revenue_database"]
    assert summary["n_known_true"] == 4  # 3 "Paid" + 1 "TRUE"
    assert summary["n_known_false"] == 4  # 3 "Unpaid" + 1 "False"
    assert summary["n_unknown"] == 1  # "Maybe"
    assert summary["n_missing"] == 2  # "" et None
    assert summary["n_known_true"] + summary["n_known_false"] == 8
    assert summary["n_unknown"] != summary["n_missing"]
    assert "Maybe" in summary["unknown_values"]

    query = report["status_normalization"]["Query1"]
    assert query["n_rows"] == 10

    status_csv = pd.read_csv(audit_config.reports_dir / "status_mapping.csv", keep_default_na=False)
    revenue_status = status_csv[status_csv["sheet"] == "Revenue_database"]
    unknown = revenue_status[revenue_status["status_quality"] == "UNKNOWN"]
    assert int(unknown["n"].sum()) == 1
    assert set(unknown["payment_status_norm"]) == {"<NA>"}, (
        "une valeur inconnue ne jamais être mappée en False"
    )


def test_duplicates_and_candidate_keys_reported(audit_config: AuditConfig) -> None:
    report = audit_script.run_audit(audit_config, write_outputs=True)
    duplicates = pd.DataFrame(report["duplicates"])
    revenue_exact = duplicates[
        (duplicates["sheet"] == "Revenue_database")
        & (duplicates["check_type"] == "exact_row")
    ].iloc[0]
    assert revenue_exact["n_rows_in_duplicates"] == 2
    assert revenue_exact["n_extra_rows"] == 1

    key_invoice = duplicates[
        (duplicates["sheet"] == "Revenue_database")
        & (duplicates["key"] == "Invoice ID")
        & (duplicates["scenario"] == "TOUS")
    ].iloc[0]
    # INV-001 (doublon exact) et INV-002 (2 scénarios) sont concernés.
    assert key_invoice["n_rows_in_duplicates"] == 4
    assert key_invoice["n_extra_rows"] == 2
    assert key_invoice["n_duplicate_groups"] == 2

    key_scenario = duplicates[
        (duplicates["sheet"] == "Revenue_database")
        & (duplicates["key"] == "Invoice ID + Scenario")
        & (duplicates["scenario"] == "TOUS")
    ].iloc[0]
    # Seul le doublon exact INV-001 reste : INV-002 est séparé par le scénario.
    assert key_scenario["n_duplicate_groups"] == 1
    assert key_scenario["n_rows_in_duplicates"] == 2

    by_scenario = duplicates[
        (duplicates["sheet"] == "Revenue_database")
        & (duplicates["key"] == "Invoice ID")
        & (duplicates["scenario"] != "TOUS")
    ].set_index("scenario")
    assert int(by_scenario.loc["Board - Forecast", "n_rows_in_duplicates"]) == 0, (
        "dans le scénario Board - Forecast, INV-002 n'apparaît qu'une fois"
    )
    assert int(by_scenario.loc["Sales - Funnel", "n_rows_in_duplicates"]) == 2, (
        "le doublon exact INV-001 reste détecté dans Sales - Funnel"
    )


def test_date_checks_parse_serials_and_datetimes(audit_config: AuditConfig) -> None:
    report = audit_script.run_audit(audit_config, write_outputs=True)
    dates = pd.DataFrame(report["date_checks"])
    revenue = dates[dates["sheet"] == "Revenue_database"]

    invoice = revenue[revenue["column"] == "Invoice date"].iloc[0]
    assert invoice["n_excel_serial"] >= 1
    assert invoice["n_text_parsed"] >= 8

    date_paid = revenue[revenue["column"] == "Date paid"].iloc[0]
    assert date_paid["n_datetime_passthrough"] == 2

    assert "column_origin" in dates.columns
    assert set(dates["column_origin"]) <= {"config", "nom_de_colonne"}


def test_frequencies_cover_requested_columns(audit_config: AuditConfig) -> None:
    report = audit_script.run_audit(audit_config, write_outputs=True)
    frequencies = pd.read_csv(audit_config.reports_dir / "value_frequencies.csv")
    revenue = frequencies[frequencies["sheet"] == "Revenue_database"]
    requested = set(report["frequency_columns"])
    assert requested - set(revenue["column"]) == set()
    source_counts = revenue[revenue["column"] == "Source"].set_index("value")["count"]
    assert int(source_counts["Legacy"]) == 5
    assert int(source_counts["Forecast"]) == 2
    assert int(source_counts["<VIDE>"]) == 1
    sales_status = revenue[revenue["column"] == "Sales status"]
    assert sales_status["present"].all()
    query = frequencies[
        (frequencies["sheet"] == "Query1") & (frequencies["column"] == "Sales status")
    ]
    assert not query["present"].iloc[0]


def test_missingness_flags_critical_columns(audit_config: AuditConfig) -> None:
    audit_script.run_audit(audit_config, write_outputs=True)
    missingness = pd.read_csv(audit_config.reports_dir / "missingness.csv")
    assert "is_critical" in missingness.columns
    critical = missingness[missingness["is_critical"]]
    assert "Invoice date" in set(critical["column"])
    assert "Date paid" in set(critical["column"])
    date_paid = critical[critical["column"] == "Date paid"].iloc[0]
    assert int(date_paid["n_missing"]) == 9  # 11 lignes - 2 dates de paiement


def test_sheet_comparison_reported(audit_config: AuditConfig) -> None:
    report = audit_script.run_audit(audit_config, write_outputs=True)
    comparison = report["sheet_comparison"]
    assert comparison["n_rows_Revenue_database"] == 11
    assert comparison["n_rows_Query1"] == 10
    assert comparison["n_columns_only_Query1"] == 3
    assert "OPEN_DECISION" in comparison["interpretation"]
    assert (audit_config.reports_dir / "source_sheet_comparison.csv").exists()


def test_copies_written_to_t1(audit_config: AuditConfig) -> None:
    report = audit_script.run_audit(audit_config, write_outputs=True)
    copies = report["copies"]
    assert copies["enabled"] is True
    assert copies["format"] in {"parquet", "csv"}
    suffix = ".parquet" if copies["format"] == "parquet" else ".csv"
    for sheet in ("Revenue_database", "Query1"):
        assert (audit_config.t1_dir / f"{sheet}{suffix}").exists()
        copied = pd.read_parquet(audit_config.t1_dir / f"{sheet}{suffix}") if suffix == ".parquet" else pd.read_csv(audit_config.t1_dir / f"{sheet}{suffix}")
        assert len(copied) == report["row_counts"][sheet]


def test_markdown_report_contents(audit_config: AuditConfig) -> None:
    audit_script.run_audit(audit_config, write_outputs=True)
    markdown = (audit_config.reports_dir / "audit_report.md").read_text(encoding="utf-8")
    assert "SHA-256" in markdown
    assert "Paid" in markdown
    assert "OPEN_DECISION" in markdown
    assert "Aucune modélisation" in markdown or "Modélisation exécutée : **False**" in markdown
    assert "Ne pas déclarer" not in markdown  # pas de fausse promesse
    assert "ne déclare pas les données prêtes" in markdown


def test_no_modeling_library_used_by_script() -> None:
    source = Path(audit_script.__file__).read_text(encoding="utf-8")
    for forbidden in ("lifelines", "sklearn", "scikit", "statsmodels"):
        assert forbidden not in source


def test_run_audit_without_outputs_creates_nothing(
    tmp_path: Path, synthetic_workbook: Path
) -> None:
    config = AuditConfig(
        source_path=synthetic_workbook,
        reports_dir=tmp_path / "reports",
        t1_dir=tmp_path / "t1",
        write_copies=False,
    )
    report = audit_script.run_audit(config, write_outputs=False)
    assert report["row_counts"]["Revenue_database"] == 11
    assert not config.reports_dir.exists()
    assert not config.t1_dir.exists()


def test_cli_returns_zero_on_valid_source(
    tmp_path: Path, synthetic_workbook: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    exit_code = audit_script.main(
        [
            "--source",
            str(synthetic_workbook),
            "--outdir",
            str(tmp_path / "reports"),
            "--t1-dir",
            str(tmp_path / "t1"),
            "--no-copies",
            "--log-level",
            "WARNING",
        ]
    )
    assert exit_code == 0
    captured = capsys.readouterr()
    assert "Aucune modélisation exécutée" in captured.out
    assert (tmp_path / "reports" / "audit_report.md").exists()


def test_cli_returns_nonzero_on_missing_source(tmp_path: Path) -> None:
    exit_code = audit_script.main(
        [
            "--source",
            str(tmp_path / "absent.xlsx"),
            "--outdir",
            str(tmp_path / "reports"),
            "--no-copies",
        ]
    )
    assert exit_code == 1
