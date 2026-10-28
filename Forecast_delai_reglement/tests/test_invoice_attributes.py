"""Tests des attributs descriptifs et de la pseudonymisation T4."""

from __future__ import annotations

from datetime import datetime

import pandas as pd
import pytest

from opencell_payment.invoice_attributes import (
    DESCRIPTOR_COLUMNS,
    anonymize_client,
    attach_invoice_descriptors,
    build_invoice_descriptors,
)

COLUMNS = [
    "Source",
    "TransType",
    "Invoice ID",
    "Invoice date",
    "End customer",
    "Billable customer",
    "Revenue category",
    "Revenue sub-category",
    "Payment terms",
    "Date payment expected",
]


def _row(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "Source": "Legacy",
        "TransType": "Invoice",
        "Invoice ID": "F-1",
        "Invoice date": datetime(2025, 1, 1),
        "End customer": "Client Alpha",
        "Billable customer": "Client Alpha",
        "Revenue category": "License",
        "Revenue sub-category": "SaaS",
        "Payment terms": "30_days",
        "Date payment expected": datetime(2025, 1, 31),
    }
    base.update(overrides)
    return base


class TestAnonymizeClient:
    def test_stable_and_non_nominative(self) -> None:
        first = anonymize_client("Client Alpha")
        second = anonymize_client("  client alpha  ")
        assert first == second
        assert first is not None and first.startswith("CL-")
        assert "ALPHA" not in first.upper()
        assert len(first) == 13

    def test_missing_returns_none(self) -> None:
        assert anonymize_client(None) is None
        assert anonymize_client(float("nan")) is None
        assert anonymize_client("   ") is None


class TestBuildInvoiceDescriptors:
    def test_one_row_per_invoice_and_no_client_name(self) -> None:
        frame = pd.DataFrame(
            [
                _row(**{"Invoice ID": "F-1"}),
                _row(**{"Invoice ID": "F-1", "Invoice date": datetime(2025, 1, 2)}),
                _row(**{"Invoice ID": "F-2", "End customer": "Client Beta"}),
            ],
            columns=COLUMNS,
        )
        descriptors = build_invoice_descriptors(frame)
        assert list(descriptors.columns) == list(DESCRIPTOR_COLUMNS)
        assert len(descriptors) == 2
        assert descriptors["Invoice ID"].is_unique
        assert descriptors["client_id"].str.startswith("CL-").all()
        assert "Client Alpha" not in descriptors.to_csv(index=False)

    def test_client_conflict_is_not_silently_resolved(self) -> None:
        frame = pd.DataFrame(
            [
                _row(**{"End customer": "Client Alpha"}),
                _row(**{"End customer": "Client Beta"}),
            ],
            columns=COLUMNS,
        )
        descriptor = build_invoice_descriptors(frame).iloc[0]
        assert bool(descriptor["client_conflict"]) is True
        assert pd.isna(descriptor["client_id"])

    def test_fallback_to_billable_customer(self) -> None:
        frame = pd.DataFrame(
            [
                _row(**{"End customer": None, "Billable customer": "Client Beta"}),
            ],
            columns=COLUMNS,
        )
        descriptor = build_invoice_descriptors(frame).iloc[0]
        assert descriptor["client_id"] == anonymize_client("Client Beta")
        assert bool(descriptor["client_conflict"]) is False

    def test_category_and_terms_conflicts_are_flagged(self) -> None:
        frame = pd.DataFrame(
            [
                _row(**{"Revenue category": "License"}),
                _row(**{"Revenue category": "Services", "Payment terms": "60_days"}),
            ],
            columns=COLUMNS,
        )
        descriptor = build_invoice_descriptors(frame).iloc[0]
        assert descriptor["revenue_category"] == "REVIEW_CONFLICT"
        assert descriptor["payment_terms"] == "REVIEW_CONFLICT"
        assert bool(descriptor["category_conflict"]) is True
        assert bool(descriptor["terms_conflict"]) is True

    def test_missing_terms_and_expected_date(self) -> None:
        frame = pd.DataFrame(
            [
                _row(**{"Payment terms": None, "Date payment expected": None}),
            ],
            columns=COLUMNS,
        )
        descriptor = build_invoice_descriptors(frame).iloc[0]
        assert descriptor["payment_terms"] == "MISSING"
        assert pd.isna(descriptor["date_payment_expected"])
        assert bool(descriptor["terms_conflict"]) is False


class TestAttachDescriptors:
    def test_merge_keeps_invoice_count(self) -> None:
        invoices = pd.DataFrame(
            {
                "Source": ["Legacy", "Legacy"],
                "Invoice ID": ["F-1", "F-2"],
                "duration_days": [10, 20],
            }
        )
        descriptors = build_invoice_descriptors(
            pd.DataFrame(
                [
                    _row(**{"Invoice ID": "F-1"}),
                    _row(**{"Invoice ID": "F-2"}),
                ],
                columns=COLUMNS,
            )
        )
        merged = attach_invoice_descriptors(invoices, descriptors)
        assert len(merged) == 2
        assert merged["client_id"].notna().all()

    def test_duplicate_descriptors_are_rejected(self) -> None:
        invoices = pd.DataFrame({"Source": ["Legacy"], "Invoice ID": ["F-1"]})
        descriptors = pd.DataFrame(
            {
                "Source": ["Legacy", "Legacy"],
                "Invoice ID": ["F-1", "F-1"],
            }
        )
        with pytest.raises(ValueError, match="dupliqués"):
            attach_invoice_descriptors(invoices, descriptors)
