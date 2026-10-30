"""Tests de la normalisation des statuts et des dates (C1/C2, §22 points 4 et 6)."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from opencell_payment.normalize import (
    build_status_mapping,
    normalize_payment_status,
    parse_dates,
    status_mapping_table,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Paid", True),
        ("paid", True),
        ("TRUE", True),
        ("True", True),
        (" true ", True),
        ("Unpaid", False),
        ("unpaid", False),
        ("False", False),
        ("FALSE", False),
    ],
)
def test_known_status_values_map_to_boolean(raw: str, expected: bool) -> None:
    norm, quality = normalize_payment_status(pd.Series([raw]))
    assert norm.iloc[0] == expected
    assert quality.iloc[0] == "KNOWN"


@pytest.mark.parametrize("raw", ["", None, float("nan"), pd.NA, "N/A", "n/a"])
def test_missing_status_becomes_na_not_false(raw: object) -> None:
    norm, quality = normalize_payment_status(pd.Series([raw], dtype="object"))
    assert bool(pd.isna(norm.iloc[0]))
    assert quality.iloc[0] == "MISSING"


@pytest.mark.parametrize("raw", ["Maybe", "inconnu", "0", "1", "-", "encours"])
def test_unknown_status_is_na_and_not_false(raw: str) -> None:
    norm, quality = normalize_payment_status(pd.Series([raw]))
    assert bool(pd.isna(norm.iloc[0])), "une valeur inconnue ne doit jamais devenir False"
    assert quality.iloc[0] == "UNKNOWN"


def test_original_values_are_preserved() -> None:
    original = pd.Series(["Paid", "Unpaid", "Inconnu"])
    norm, _quality = normalize_payment_status(original)
    assert original.tolist() == ["Paid", "Unpaid", "Inconnu"]
    assert list(norm.astype("object")) == [True, False, pd.NA]


def test_status_mapping_table_counts() -> None:
    raw = pd.Series(["Paid", "Paid", "Unpaid", "Peut-être", "", None])
    norm, quality = normalize_payment_status(raw)
    table = status_mapping_table(raw, norm, quality)
    assert set(table.columns) == {
        "raw_value",
        "payment_status_norm",
        "status_quality",
        "n",
    }
    assert int(table["n"].sum()) == len(raw)
    unknown = table[table["status_quality"] == "UNKNOWN"]
    assert int(unknown["n"].sum()) == 1
    missing = table[table["status_quality"] == "MISSING"]
    assert int(missing["n"].sum()) == 2
    known_true = table[table["payment_status_norm"] == True]  # noqa: E712
    assert int(known_true["n"].sum()) == 2


def test_build_status_mapping_is_lowercase_keys() -> None:
    mapping = build_status_mapping()
    assert mapping == {"paid": True, "true": True, "unpaid": False, "false": False}


def test_parse_dates_passthrough_datetime() -> None:
    values = pd.to_datetime(["2026-01-15", None, "2026-02-01"])
    parsed, report = parse_dates(values, column="Invoice date")
    assert parsed.notna().sum() == 2
    assert report.n_datetime_passthrough == 2
    assert report.n_missing_input == 1
    assert report.n_invalid == 0
    assert report.min_date == "2026-01-15"
    assert report.max_date == "2026-02-01"


def test_parse_dates_excel_serial_number() -> None:
    # 45123 = 2023-07-16 avec l'origine Excel 1899-12-30
    parsed, report = parse_dates(pd.Series([45123.0, 45124.0]), column="Invoice date")
    assert parsed.iloc[0] == pd.Timestamp("2023-07-16")
    assert report.n_excel_serial == 2
    assert report.n_invalid == 0


def test_parse_dates_out_of_range_serial_is_invalid() -> None:
    parsed, report = parse_dates(pd.Series([5000000.0]), column="Invoice date")
    assert bool(pd.isna(parsed.iloc[0]))
    assert report.n_invalid == 1


def test_parse_dates_text_formats() -> None:
    parsed, report = parse_dates(
        pd.Series(["2026-03-01", "15/04/2026", "2026-05-02 00:00:00"]),
        column="Date paid",
    )
    assert parsed.notna().sum() == 3
    assert report.n_text_parsed == 3
    assert parsed.iloc[0] == pd.Timestamp("2026-03-01")
    assert parsed.iloc[1] == pd.Timestamp("2026-04-15")


def test_parse_dates_invalid_text_counted_not_dropped() -> None:
    parsed, report = parse_dates(pd.Series(["abc", None, "2026-01-01"]), column="Due date")
    assert len(parsed) == 3
    assert report.n_invalid == 1
    assert report.n_missing_input == 1
    assert bool(pd.isna(parsed.iloc[0]))


def test_parse_dates_empty_string_is_missing_not_zero() -> None:
    parsed, report = parse_dates(pd.Series([""]), column="Date paid")
    assert bool(pd.isna(parsed.iloc[0]))
    assert report.n_missing_input == 1
    assert report.n_invalid == 0


def test_parse_dates_plausible_bounds_flagged_but_kept() -> None:
    parsed, report = parse_dates(pd.Series(["1800-01-01"]), column="Invoice date")
    assert parsed.notna().iloc[0]
    assert report.n_implausible == 1


def test_parse_dates_numeric_text_serial() -> None:
    parsed, report = parse_dates(pd.Series(["45123"]), column="Invoice date")
    assert parsed.iloc[0] == pd.Timestamp("2023-07-16")
    assert report.n_excel_serial == 1
