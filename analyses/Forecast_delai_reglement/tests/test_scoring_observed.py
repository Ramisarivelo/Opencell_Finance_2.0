"""Tests de non-regression : les scores ignorent les durees censurees."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parents[1]


def _load_script(name: str):
    path = ROOT / "scripts" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"_{name}", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize(
    ("script_name", "prediction_columns"),
    [
        ("run_kaplan_meier", ("km_P50",)),
        ("run_cox", ("cox_P50", "km_P50")),
    ],
)
def test_score_partition_excludes_censored_rows(
    script_name: str, prediction_columns: tuple[str, ...]
) -> None:
    module = _load_script(script_name)
    frame = pd.DataFrame(
        {
            "duration_days": [10.0, 20.0],
            "event": [1, 0],
            "B1_delay": [10.0, 500.0],
            "B3_delay": [10.0, 500.0],
        }
    )
    for column in prediction_columns:
        frame[column] = [10.0, 500.0]

    rows = module._score_partition(
        frame,
        partition_id="synthetic",
        block="selection",
        fold_id="S1",
        role="validation",
    )

    assert rows
    for row in rows:
        assert row["n_evaluated"] == 1.0
        assert row["n_observed"] == 1
        assert row["mae_days"] == 0.0
        assert row["bias_days"] == 0.0
