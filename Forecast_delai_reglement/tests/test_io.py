"""Tests de lecture seule, SHA-256, profils et comparaison des feuilles (B1/B2)."""

from __future__ import annotations

import hashlib
from pathlib import Path

import pandas as pd
import pytest

from opencell_payment.io import (
    compare_sheets,
    profile_columns,
    read_revenue_workbook,
    sha256_file,
    value_frequencies,
)


def test_sha256_file_matches_hashlib(tmp_path: Path) -> None:
    target = tmp_path / "sample.bin"
    payload = b"opencell-audit-t1"
    target.write_bytes(payload)
    assert sha256_file(target) == hashlib.sha256(payload).hexdigest()


def test_sha256_file_missing_raises(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        sha256_file(tmp_path / "absent.xlsx")


def test_read_workbook_missing_file_raises(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        read_revenue_workbook(tmp_path / "absent.xlsx")


def test_read_workbook_missing_sheet_raises(tmp_path: Path) -> None:
    path = tmp_path / "incomplete.xlsx"
    pd.DataFrame({"a": [1]}).to_excel(path, sheet_name="Revenue_database", index=False)
    with pytest.raises(ValueError, match="Feuilles manquantes"):
        read_revenue_workbook(path)


def test_read_workbook_is_read_only(synthetic_workbook: Path) -> None:
    before = sha256_file(synthetic_workbook)
    frames = read_revenue_workbook(synthetic_workbook)
    after = sha256_file(synthetic_workbook)
    assert before == after, "le fichier source ne doit pas être modifié"
    assert set(frames) == {"Revenue_database", "Query1"}
    assert len(frames["Revenue_database"]) == 11
    assert len(frames["Query1"]) == 10


def test_profile_columns_reports_missing_and_distinct() -> None:
    frame = pd.DataFrame({"col_a": ["x", "x", None], "col_b": [1, 2, 3]})
    profile = profile_columns(frame, "Sheet1")
    assert list(profile["sheet"]) == ["Sheet1", "Sheet1"]
    row_a = profile[profile["column"] == "col_a"].iloc[0]
    assert row_a["n_missing"] == 1
    assert row_a["n_distinct"] == 1
    assert "x (2)" in row_a["top_values"]


def test_value_frequencies_flags_absent_column() -> None:
    frame = pd.DataFrame({"Source": ["Legacy", "Legacy", "Forecast"]})
    table = value_frequencies(frame, ["Source", "Sales status"], "Revenue_database")
    present = table[table["column"] == "Source"]
    assert present["present"].all()
    legacy = present[present["value"] == "Legacy"].iloc[0]
    assert legacy["count"] == 2
    assert abs(float(legacy["pct"]) - 66.6667) < 0.01
    absent = table[table["column"] == "Sales status"].iloc[0]
    assert not bool(absent["present"])
    assert absent["value"] == "<COLONNE ABSENTE>"


def test_value_frequencies_counts_empty_values_explicitly() -> None:
    frame = pd.DataFrame({"Payment status": ["Paid", None, ""]})
    table = value_frequencies(frame, ["Payment status"], "S")
    assert "<VIDE>" in set(table["value"])
    assert int(table["count"].sum()) == 3


def test_compare_sheets_detects_column_and_row_differences(revenue_frame: pd.DataFrame) -> None:
    from .conftest import build_query_frame

    query = build_query_frame(revenue_frame)
    metrics, detail = compare_sheets(revenue_frame, query, "Revenue_database", "Query1")
    values = {row["metric"]: row["value"] for _, row in metrics.iterrows()}
    assert values["n_rows_Revenue_database"] == 11
    assert values["n_rows_Query1"] == 10
    assert values["n_columns_only_Revenue_database"] == 1
    assert "Sales status" in str(values["columns_only_Revenue_database"])
    assert values["n_columns_only_Query1"] == 3
    assert "Aging Bucket" in str(values["columns_only_Query1"])
    assert values["n_rows_value_only_Revenue_database"] >= 1
    assert int(values["n_columns_with_different_values"]) >= 1
    assert not detail.empty


def test_compare_sheets_identical_frames_are_shared(revenue_frame: pd.DataFrame) -> None:
    metrics, detail = compare_sheets(revenue_frame, revenue_frame.copy(), "A", "B")
    values = {row["metric"]: row["value"] for _, row in metrics.iterrows()}
    assert values["n_rows_value_only_A"] == 0
    assert values["n_rows_value_only_B"] == 0
    assert values["n_rows_shared_value_a_and_b"] == 22
    assert detail.empty


def test_compare_sheets_aligns_datetime_with_excel_serials_and_row_order() -> None:
    dates = pd.to_datetime(["2024-05-31", "2026-01-31", "2025-12-31", None])
    frame_a = pd.DataFrame({"Period": dates, "Amount": [10.0, 20.0, 30.0, 40.0]})
    serials = [
        (value - pd.Timestamp("1899-12-30")) // pd.Timedelta("1D")
        if pd.notna(value)
        else None
        for value in dates
    ]
    frame_b = pd.DataFrame(
        {
            "Period": [serials[3], serials[1], serials[0], serials[2]],
            "Amount": [40.0, 20.0, 10.0, 30.0],
        }
    )
    metrics, detail = compare_sheets(frame_a, frame_b, "Revenue_database", "Query1")
    values = {row["metric"]: row["value"] for _, row in metrics.iterrows()}
    assert values["n_rows_shared_value_a_and_b"] == 8
    assert values["n_rows_value_only_Revenue_database"] == 0
    assert values["n_rows_value_only_Query1"] == 0
    assert "Period:datetime_vs_serial" in str(values["canonicalization_rules"])
    assert values["n_columns_with_different_values"] == 0
    assert values["columns_with_different_values"] == "<aucune>"
    assert detail.empty


def test_compare_sheets_aligns_bool_object_with_numeric() -> None:
    frame_a = pd.DataFrame({"Bad debt status": [1.0, 0.0, float("nan")]})
    frame_b = pd.DataFrame(
        {"Bad debt status": pd.Series([True, False, None], dtype=object)}
    )
    metrics, detail = compare_sheets(frame_a, frame_b, "Revenue_database", "Query1")
    values = {row["metric"]: row["value"] for _, row in metrics.iterrows()}
    assert values["n_rows_shared_value_a_and_b"] == 6
    assert values["n_rows_value_only_Revenue_database"] == 0
    assert values["n_rows_value_only_Query1"] == 0
    assert "Bad debt status:object_to_numeric" in str(values["canonicalization_rules"])
    assert detail.empty


def test_compare_sheets_string_fallback_reports_real_differences() -> None:
    frame_a = pd.DataFrame({"Amount": [1000.0, 2000.0]})
    frame_b = pd.DataFrame({"Amount": pd.Series(["abc", "def"], dtype=object)})
    metrics, detail = compare_sheets(frame_a, frame_b, "A", "B")
    values = {row["metric"]: row["value"] for _, row in metrics.iterrows()}
    assert values["n_rows_value_only_A"] == 2
    assert values["n_rows_value_only_B"] == 2
    assert "Amount:string_fallback" in str(values["canonicalization_rules"])
    assert values["columns_with_different_values"] == "Amount"
    assert len(detail) == 4

