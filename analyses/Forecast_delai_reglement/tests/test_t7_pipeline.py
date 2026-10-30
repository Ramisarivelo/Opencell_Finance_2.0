"""Test d'integration T7 sur un jeu synthetique, sans donnees reelles."""

from __future__ import annotations

from pathlib import Path

import pandas as pd

from opencell_payment.config import T7Config
from run_kaplan_meier import run


def _row(
    *,
    partition_id: str,
    block: str,
    fold_id: str,
    role: str,
    cutoff: str,
    invoice_date: str,
    duration: float,
    event: int,
    client_id: str,
    category: str,
    invoice_id: str,
) -> dict[str, object]:
    return {
        "partition_id": partition_id,
        "block": block,
        "fold_id": fold_id,
        "role": role,
        "cutoff_date": cutoff,
        "canonical_invoice_id": invoice_id,
        "Source": "Opencell",
        "invoice_date": invoice_date,
        "duration_days": duration,
        "event": event,
        "model_eligible": "True",
        "client_id": client_id,
        "revenue_category": category,
    }


def _synthetic_t6() -> pd.DataFrame:
    rows: list[dict[str, object]] = []
    for index, (duration, event) in enumerate(
        [(10, 1), (12, 1), (14, 1), (16, 1), (18, 1), (20, 1), (22, 0), (24, 1)]
    ):
        rows.append(
            _row(
                partition_id="S1_TRAIN",
                block="selection",
                fold_id="S1",
                role="train",
                cutoff="2024-12-31",
                invoice_date=f"2024-0{1 + index}-01",
                duration=duration,
                event=event,
                client_id="CL-A",
                category="License",
                invoice_id=f"S1-T-{index}",
            )
        )
    for index, duration in enumerate([30, 31, 32, 33, 34, 35]):
        rows.append(
            _row(
                partition_id="S1_TRAIN",
                block="selection",
                fold_id="S1",
                role="train",
                cutoff="2024-12-31",
                invoice_date="2024-03-01",
                duration=duration,
                event=1,
                client_id="CL-B",
                category="Services",
                invoice_id=f"S1-B-{index}",
            )
        )
    for index, (duration, event) in enumerate([(11, 1), (13, 1), (15, 0), (17, 1)]):
        rows.append(
            _row(
                partition_id="S1_VAL",
                block="selection",
                fold_id="S1",
                role="validation",
                cutoff="2024-12-31",
                invoice_date="2025-01-01",
                duration=duration,
                event=event,
                client_id="CL-A",
                category="License",
                invoice_id=f"S1-V-{index}",
            )
        )
    for index, (duration, event) in enumerate(
        [(5, 1), (10, 1), (15, 1), (20, 1), (25, 1), (30, 1), (35, 0), (40, 1), (45, 1), (50, 1)]
    ):
        rows.append(
            _row(
                partition_id="CAL_TRAIN",
                block="calibration",
                fold_id="CAL",
                role="train",
                cutoff="2025-12-31",
                invoice_date=f"2025-0{1 + index % 9}-01",
                duration=duration,
                event=event,
                client_id="CL-C",
                category="Other",
                invoice_id=f"CAL-T-{index}",
            )
        )
    for index, (duration, event) in enumerate([(12, 1), (24, 1), (36, 0)]):
        rows.append(
            _row(
                partition_id="CAL_VAL",
                block="calibration",
                fold_id="CAL",
                role="calibration",
                cutoff="2025-12-31",
                invoice_date="2026-01-01",
                duration=duration,
                event=event,
                client_id="CL-C",
                category="Other",
                invoice_id=f"CAL-V-{index}",
            )
        )
    for index in range(4):
        rows.append(
            _row(
                partition_id="TEST_TRAIN",
                block="test",
                fold_id="TEST",
                role="train",
                cutoff="2026-09-30",
                invoice_date="2026-01-01",
                duration=999,
                event=1,
                client_id="CL-Z",
                category="Other",
                invoice_id=f"TEST-T-{index}",
            )
        )
    for index in range(4):
        rows.append(
            _row(
                partition_id="TEST_FINAL",
                block="test",
                fold_id="TEST",
                role="test",
                cutoff="2026-09-30",
                invoice_date="2026-02-01",
                duration=999,
                event=1,
                client_id="CL-Z",
                category="Other",
                invoice_id=f"TEST-F-{index}",
            )
        )
    return pd.DataFrame(rows)


def test_t7_pipeline_excludes_test_and_writes_all_outputs(tmp_path: Path) -> None:
    dataset_path = tmp_path / "t6_features.csv"
    _synthetic_t6().to_csv(dataset_path, index=False)

    config = T7Config(
        t6_dataset_csv_path=dataset_path,
        t7_dir=tmp_path / "t7",
        reports_dir=tmp_path / "reports",
        figures_dir=tmp_path / "figures",
        min_global_observations=5,
        min_global_events=2,
        min_category_observations=3,
        min_category_events=1,
        min_client_observations=3,
        min_client_events=1,
    )
    summary = run(config)

    counts = summary["counts"]
    assert summary["modeling_performed"] is True
    assert counts["failed_checks"] == 0
    assert counts["fit_partitions"] == 2
    assert counts["test_rows_excluded"] == 8
    assert counts["train_censored"] >= 1
    assert counts["p50_estimated"] > 0
    assert summary["test_final_evaluated"] is False
    assert summary["final_model_selected"] is False
    assert len(summary["checks"]) == 10

    predictions = pd.read_csv(config.t7_dir / "t7_predictions_dev.csv")
    assert not predictions.empty
    assert set(predictions["block"]) == {"selection", "calibration"}
    assert not predictions["block"].eq("test").any()
    assert predictions["km_P50_source"].isin(
        ["CLIENT", "CATEGORY", "GLOBAL", "UNAVAILABLE"]
    ).all()
    assert (config.t7_dir / "t7_curves.csv").exists()
    assert (config.t7_dir / "t7_quantiles.csv").exists()
    assert (config.t7_dir / "t7_scores_dev.csv").exists()
    assert (config.t7_dir / "t7_checks.csv").exists()
    assert (config.t7_dir / "t7_summary.json").exists()
    assert (config.reports_dir / "t7_kaplan_meier_report.md").exists()
    assert (config.reports_dir / "t7_kaplan_meier_report.json").exists()
    assert (config.figures_dir / "t7_km_global.png").exists()
    assert "test_rows_excluded" in counts
