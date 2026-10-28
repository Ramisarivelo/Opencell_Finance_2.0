"""Tests T5 — protocole temporel, partitions, censure et empreintes."""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd
import pytest

from opencell_payment.config import ConfigError, T5Config
from opencell_payment.temporal import (
    BLOCK_CALIBRATION,
    BLOCK_SELECTION,
    BLOCK_TEST,
    TemporalProtocol,
    build_main_membership,
    build_partition_assignments,
    build_temporal_protocol_outputs,
    validate_temporal_protocol,
)


def _synthetic_canonical() -> pd.DataFrame:
    rows: list[dict[str, object]] = []
    counter = 0
    for year in range(2020, 2027):
        months = range(1, 10) if year == 2026 else range(1, 13)
        for month in months:
            for index in range(7):
                counter += 1
                invoice_date = pd.Timestamp(year=year, month=month, day=min(2 + index * 4, 27))
                paid = index < 5
                date_paid = invoice_date + pd.Timedelta(days=30) if paid else pd.NaT
                rows.append(
                    {
                        "canonical_invoice_id": f"INV-{counter:05d}",
                        "Source": "Legacy",
                        "Invoice ID": f"INV-{counter:05d}",
                        "canonical_quality": "OK",
                        "canonical_Invoice date": invoice_date,
                        "canonical_Date paid": date_paid,
                        "payment_status_norm": paid,
                    }
                )
    return pd.DataFrame(rows)


def _synthetic_descriptors(canonical: pd.DataFrame) -> pd.DataFrame:
    clients = [f"CL-{index:02d}" for index in range(10)]
    return pd.DataFrame(
        {
            "Source": canonical["Source"],
            "Invoice ID": canonical["Invoice ID"],
            "client_id": [clients[index % len(clients)] for index in range(len(canonical))],
            "revenue_category": "License",
            "payment_terms": "30 days",
        }
    )


def _test_config(tmp_path: Path) -> T5Config:
    return T5Config(
        canonical_csv_path=tmp_path / "canonical.csv",
        t1_csv_path=tmp_path / "t1.csv",
        reports_dir=tmp_path / "reports",
        t5_dir=tmp_path / "t5",
        source_audit_json=tmp_path / "missing_audit.json",
    )


def test_protocol_blocks_are_disjoint_and_ordered() -> None:
    canonical = _synthetic_canonical()
    descriptors = _synthetic_descriptors(canonical)
    outputs = build_temporal_protocol_outputs(canonical, descriptors=descriptors)
    checks = outputs["checks"].set_index("check_id")
    for check_id in ("T5-01", "T5-02", "T5-03", "T5-04", "T5-05", "T5-06", "T5-07"):
        assert checks.loc[check_id, "status"] == "PASS", checks.loc[check_id].to_dict()

    membership = outputs["membership"]
    blocks = {
        block: set(membership.loc[membership["block"].eq(block), "canonical_invoice_id"])
        for block in (BLOCK_SELECTION, BLOCK_CALIBRATION, BLOCK_TEST)
    }
    assert not blocks[BLOCK_SELECTION] & blocks[BLOCK_CALIBRATION]
    assert not blocks[BLOCK_SELECTION] & blocks[BLOCK_TEST]
    assert not blocks[BLOCK_CALIBRATION] & blocks[BLOCK_TEST]


def test_train_labels_do_not_reveal_future_payment() -> None:
    invoice_date = pd.Timestamp("2022-12-15")
    canonical = pd.DataFrame(
        [
            {
                "canonical_invoice_id": "INV-FUTURE",
                "Source": "Legacy",
                "Invoice ID": "INV-FUTURE",
                "canonical_quality": "OK",
                "canonical_Invoice date": invoice_date,
                "canonical_Date paid": pd.Timestamp("2023-02-01"),
                "payment_status_norm": True,
            }
        ]
    )
    protocol = TemporalProtocol()
    assignments = build_partition_assignments(canonical, protocol)
    train = assignments.loc[
        assignments["partition_id"].eq("selection|S1|train")
    ].iloc[0]
    validation = assignments.loc[
        assignments["partition_id"].eq("selection|S1|validation")
    ]
    assert train["event"] == 0
    assert train["target_state"] == "CENSORED"
    assert validation.empty or validation["canonical_invoice_id"].ne("INV-FUTURE").all()


def test_validation_partition_observes_payment_after_train_cutoff() -> None:
    invoice_date = pd.Timestamp("2023-06-15")
    canonical = pd.DataFrame(
        [
            {
                "canonical_invoice_id": "INV-OBS",
                "Source": "Legacy",
                "Invoice ID": "INV-OBS",
                "canonical_quality": "OK",
                "canonical_Invoice date": invoice_date,
                "canonical_Date paid": pd.Timestamp("2023-08-01"),
                "payment_status_norm": True,
            }
        ]
    )
    protocol = TemporalProtocol()
    assignments = build_partition_assignments(canonical, protocol)
    validation = assignments.loc[
        assignments["partition_id"].eq("selection|S1|validation")
    ].iloc[0]
    assert validation["event"] == 1
    assert validation["duration_days"] == 47


def test_fingerprints_are_stable_and_sensitive_to_protocol() -> None:
    canonical = _synthetic_canonical()
    protocol = TemporalProtocol()
    outputs_a = build_temporal_protocol_outputs(canonical, descriptors=_synthetic_descriptors(canonical))
    outputs_b = build_temporal_protocol_outputs(canonical, descriptors=_synthetic_descriptors(canonical))
    assert outputs_a["fingerprints"] == outputs_b["fingerprints"]

    changed = TemporalProtocol(test_start="2026-02-01")
    assert changed.fingerprint() != protocol.fingerprint()


def test_membership_is_unique_per_invoice() -> None:
    canonical = _synthetic_canonical()
    protocol = TemporalProtocol()
    membership = build_main_membership(canonical, protocol)
    duplicated = membership["canonical_invoice_id"].duplicated().sum()
    assert duplicated == 0
    assert membership["block"].isin(
        [BLOCK_SELECTION, BLOCK_CALIBRATION, BLOCK_TEST]
    ).all()


def test_invalid_protocol_is_rejected() -> None:
    with pytest.raises(ConfigError):
        T5Config(calibration_start="2024-06-01")
    with pytest.raises(ConfigError):
        T5Config(selection_folds=(("S1", "2022-12-31", "2022-12-01", "2022-12-31"),))
    with pytest.raises(ConfigError):
        T5Config(selection_folds=())


def test_validation_detects_overlap() -> None:
    canonical = _synthetic_canonical()
    protocol = TemporalProtocol()
    assignments = build_partition_assignments(canonical, protocol)
    membership = build_main_membership(canonical, protocol)

    tampered = assignments.copy()
    train_mask = tampered["partition_id"].eq("selection|S1|train")
    evaluation_mask = tampered["partition_id"].eq("selection|S1|validation")
    first_eval_id = tampered.loc[evaluation_mask, "canonical_invoice_id"].iloc[0]
    tampered.loc[train_mask, "canonical_invoice_id"] = first_eval_id

    checks = validate_temporal_protocol(canonical, tampered, membership, protocol)
    status = checks.set_index("check_id").loc["T5-03", "status"]
    assert status == "FAIL"


def test_script_outputs_and_support(tmp_path: Path) -> None:
    from run_temporal_validation import run

    canonical = _synthetic_canonical()
    descriptors = _synthetic_descriptors(canonical)
    canonical_path = tmp_path / "canonical.csv"
    t1_path = tmp_path / "t1.csv"
    canonical.to_csv(canonical_path, index=False)
    t1 = descriptors.copy()
    t1["TransType"] = "Invoice"
    t1["End customer"] = t1["client_id"]
    t1["Billable customer"] = t1["client_id"]
    t1["Revenue category"] = "License"
    t1["Revenue sub-category"] = "License Enterprise SaaS"
    t1["Payment terms"] = "30 days"
    t1["Date payment expected"] = pd.NaT
    t1.to_csv(t1_path, index=False)

    config = _test_config(tmp_path)
    payload = run(config, tmp_path / "missing_audit.json")

    assert payload["counts"]["failed_checks"] == 0
    assert payload["modeling_performed"] is False
    assert (tmp_path / "t5" / "t5_protocol.json").exists()
    assert (tmp_path / "t5" / "t5_main_partition_membership.csv").exists()
    assert (tmp_path / "reports" / "t5_validation_checks.csv").exists()
    protocol = json.loads(
        (tmp_path / "t5" / "t5_protocol.json").read_text(encoding="utf-8")
    )
    assert protocol["protocol_fingerprint"] == payload["protocol"]["protocol_fingerprint"]
    assert len(protocol["assignment_fingerprint"]) == 64
