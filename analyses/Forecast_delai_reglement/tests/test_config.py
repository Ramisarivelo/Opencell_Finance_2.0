"""Tests de la configuration centralisée (sous-tâche A2)."""

from __future__ import annotations

from pathlib import Path

import pytest

from opencell_payment.config import (
    CANDIDATE_KEYS,
    CRITICAL_COLUMNS,
    FORECAST_EVENT_KEY_COLUMNS,
    FORECAST_NEAR_MISS_KEY_COLUMNS,
    AuditConfig,
    ConfigError,
    REPO_ROOT,
    T2Config,
    validate_config,
)


def test_default_paths_are_repository_relative() -> None:
    config = AuditConfig()
    assert config.source_path.is_absolute()
    assert config.source_path.is_relative_to(REPO_ROOT)
    assert config.reports_dir.is_relative_to(REPO_ROOT)
    assert config.t1_dir.is_relative_to(REPO_ROOT)


def test_no_personal_path_hardcoded() -> None:
    config = AuditConfig()
    for path in (config.source_path, config.reports_dir, config.t1_dir):
        assert "Users" not in str(path)
        assert "C:/Projet" not in str(path)


def test_valid_config_has_no_errors() -> None:
    assert validate_config(
        sheets=("Revenue_database", "Query1"),
        status_true=frozenset({"paid", "true"}),
        status_false=frozenset({"unpaid", "false"}),
        candidate_keys=CANDIDATE_KEYS,
        critical_columns=CRITICAL_COLUMNS,
        frequency_columns=("Source", "Payment status"),
    ) == []


def test_overlapping_status_values_rejected() -> None:
    with pytest.raises(ConfigError):
        AuditConfig(
            status_true=frozenset({"paid"}),
            status_false=frozenset({"paid"}),
        )


def test_empty_sheets_rejected() -> None:
    with pytest.raises(ConfigError):
        AuditConfig(sheet_names=())


def test_invalid_log_level_rejected() -> None:
    with pytest.raises(ConfigError):
        AuditConfig(log_level="info")


def test_status_mapping_is_disjoint() -> None:
    mapping = AuditConfig().status_mapping
    assert mapping["paid"] is True
    assert mapping["true"] is True
    assert mapping["unpaid"] is False
    assert mapping["false"] is False
    assert set(mapping.values()) == {True, False}


def test_critical_columns_non_empty_unique() -> None:
    assert len(CRITICAL_COLUMNS) > 0
    assert len(set(CRITICAL_COLUMNS)) == len(CRITICAL_COLUMNS)
    assert all(isinstance(column, str) for column in CRITICAL_COLUMNS)


def test_candidate_keys_non_empty() -> None:
    assert len(CANDIDATE_KEYS) > 0
    for key in CANDIDATE_KEYS:
        assert len(key) > 0


def test_config_is_frozen() -> None:
    config = AuditConfig()
    with pytest.raises(Exception):
        config.log_level = "DEBUG"  # type: ignore[misc]


def test_reports_dir_defaults() -> None:
    config = AuditConfig()
    assert config.reports_dir == REPO_ROOT / "data" / "reports" / "eda"
    assert isinstance(config.reports_dir, Path)


def test_t2_config_defaults_are_repository_relative() -> None:
    config = T2Config()
    assert config.t1_csv_path.is_absolute()
    assert config.t1_csv_path.is_relative_to(REPO_ROOT)
    assert config.t2_dir.is_relative_to(REPO_ROOT)
    assert config.reports_dir.is_relative_to(REPO_ROOT)


def test_t2_event_key_columns_are_unique_non_empty() -> None:
    assert len(FORECAST_EVENT_KEY_COLUMNS) > 0
    assert len(set(FORECAST_EVENT_KEY_COLUMNS)) == len(FORECAST_EVENT_KEY_COLUMNS)
    assert all(isinstance(column, str) and column for column in FORECAST_EVENT_KEY_COLUMNS)


def test_t2_near_miss_key_is_subset_of_event_key() -> None:
    assert set(FORECAST_NEAR_MISS_KEY_COLUMNS) <= set(FORECAST_EVENT_KEY_COLUMNS)


def test_t2_config_rejects_near_miss_outside_event_key() -> None:
    with pytest.raises(ConfigError, match="near_miss"):
        T2Config(
            event_key_columns=("A", "B"),
            near_miss_key_columns=("A", "C"),
        )


def test_t2_config_rejects_invalid_log_level() -> None:
    with pytest.raises(ConfigError):
        T2Config(log_level="info")


def test_t2_config_is_frozen() -> None:
    config = T2Config()
    with pytest.raises(Exception):
        config.log_level = "DEBUG"  # type: ignore[misc]
