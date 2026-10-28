"""Tests des cibles de survie (T3) : durée, censure, revues, exclusions."""

from __future__ import annotations

from datetime import datetime

import pandas as pd
import pytest

from opencell_payment.config import (
    TARGET_STATE_CANDIDATE,
    TARGET_STATE_CENSORED,
    TARGET_STATE_EXCLUDED_LABEL,
    TARGET_STATE_OUT_OF_SCOPE,
    TARGET_STATE_REVIEW,
    ConfigError,
    T3Config,
)
from opencell_payment.grain import build_canonical_invoices
from opencell_payment.targets import (
    attach_invoice_payment_status,
    build_survival_targets,
    build_targets_from_historical,
    censoring_sensitivity,
    exclusion_breakdown,
    resolve_cutoff_date,
    survival_target_summary,
    validate_survival_targets,
)

HISTORICAL_COLUMNS = [
    "Source",
    "TransType",
    "Invoice ID",
    "Payment status",
    "Scenario",
    "Period",
    "Invoice date",
    "Date paid",
    "Period start date",
    "Period end date",
]


def _hist_row(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "Source": "Legacy",
        "TransType": "Invoice",
        "Invoice ID": "OPEN-F-202601-0001",
        "Payment status": "Paid",
        "Scenario": "Sales - Funnel",
        "Period": "2026-01-31",
        "Invoice date": datetime(2026, 1, 1),
        "Date paid": datetime(2026, 2, 5),
        "Period start date": datetime(2026, 1, 1),
        "Period end date": datetime(2026, 1, 31),
    }
    base.update(overrides)
    return base


def build_historical_frame() -> pd.DataFrame:
    rows = [
        # 1. Payée avant clôture (2026-09) -> CANDIDATE
        _hist_row(**{"Invoice ID": "PAID-BEFORE"}),
        _hist_row(**{"Invoice ID": "PAID-BEFORE", "Scenario": "Board - Forecast"}),
        # 2. Payée le jour de la facture -> CANDIDATE durée 0
        _hist_row(
            **{
                "Invoice ID": "SAME-DAY",
                "Invoice date": datetime(2026, 3, 10),
                "Date paid": datetime(2026, 3, 10),
            }
        ),
        # 3. Payée après la clôture -> CENSORED (recensure, TST-04)
        _hist_row(
            **{
                "Invoice ID": "PAID-AFTER",
                "Invoice date": datetime(2026, 8, 1),
                "Date paid": datetime(2026, 10, 15),
            }
        ),
        # 4. Ouverte à la clôture -> CENSORED
        _hist_row(
            **{
                "Invoice ID": "OPEN-AT-CUTOFF",
                "Payment status": "False",
                "Invoice date": datetime(2026, 7, 1),
                "Date paid": None,
            }
        ),
        # 5. Paid sans Date paid -> REVIEW (BR-06)
        _hist_row(
            **{
                "Invoice ID": "PAID-NO-DATE",
                "Invoice date": datetime(2026, 2, 1),
                "Date paid": None,
            }
        ),
        # 6. Date paid < Invoice date -> EXCLUDED_LABEL (BR-06)
        _hist_row(
            **{
                "Invoice ID": "PAY-BEFORE-INVOICE",
                "Invoice date": datetime(2026, 5, 20),
                "Date paid": datetime(2026, 5, 1),
            }
        ),
        # 7. Invoice date après clôture -> OUT_OF_SCOPE
        _hist_row(
            **{
                "Invoice ID": "AFTER-CUTOFF",
                "Invoice date": datetime(2026, 10, 1),
                "Date paid": datetime(2026, 10, 5),
            }
        ),
        # 8. Statut inconnu -> REVIEW
        _hist_row(
            **{
                "Invoice ID": "UNKNOWN-STATUS",
                "Payment status": "SomethingElse",
                "Invoice date": datetime(2026, 4, 1),
                "Date paid": None,
            }
        ),
        # 9. Unpaid mais Date paid renseignée -> REVIEW
        _hist_row(
            **{
                "Invoice ID": "UNPAID-WITH-DATE",
                "Payment status": "False",
                "Invoice date": datetime(2026, 4, 1),
                "Date paid": datetime(2026, 4, 10),
            }
        ),
        # 10. Délai long (pas de plafond 365, BR-07)
        _hist_row(
            **{
                "Invoice ID": "LONG-DELAY",
                "Invoice date": datetime(2015, 1, 1),
                "Date paid": datetime(2020, 6, 1),
            }
        ),
        # 11. Facture en conflit de Date paid (canonical REVIEW)
        _hist_row(
            **{
                "Invoice ID": "CONFLICT",
                "Date paid": datetime(2026, 3, 1),
            }
        ),
        _hist_row(
            **{
                "Invoice ID": "CONFLICT",
                "Date paid": datetime(2026, 4, 1),
                "Scenario": "Board - Forecast",
            }
        ),
        # 12. Ligne Forecast (ne doit jamais entrer dans les cibles)
        _hist_row(
            **{
                "Source": "Forecast",
                "Invoice ID": "FC-001",
                "Payment status": "Unpaid",
                "Date paid": None,
            }
        ),
        # 13. Legacy + TransType Forecast (hors périmètre T3)
        _hist_row(
            **{
                "Invoice ID": "LEGACY-FC",
                "TransType": "Forecast",
                "Payment status": "Unpaid",
                "Date paid": None,
            }
        ),
    ]
    return pd.DataFrame(rows, columns=HISTORICAL_COLUMNS)


class TestResolveCutoff:
    def test_last_day_february_leap(self) -> None:
        assert resolve_cutoff_date("2024-02") == pd.Timestamp(2024, 2, 29)

    def test_last_day_september(self) -> None:
        assert resolve_cutoff_date("2026-09") == pd.Timestamp(2026, 9, 30)

    def test_invalid_format_raises(self) -> None:
        with pytest.raises(ValueError):
            resolve_cutoff_date("2026/09")
        with pytest.raises(ValueError):
            resolve_cutoff_date("2026-13")


class TestT3Config:
    def test_default_cutoff_valid(self) -> None:
        config = T3Config()
        assert config.cutoff == "2026-09"

    def test_invalid_cutoff_raises(self) -> None:
        with pytest.raises(ConfigError):
            T3Config(cutoff="septembre")


@pytest.fixture(scope="module")
def targets() -> pd.DataFrame:
    frame = build_historical_frame()
    return build_targets_from_historical(frame, "2026-09")


class TestBuildSurvivalTargets:
    def _state(self, targets: pd.DataFrame, invoice_id: str) -> pd.Series:
        rows = targets[targets["Invoice ID"] == invoice_id]
        assert len(rows) >= 1, invoice_id
        return rows.iloc[0]

    def test_paid_before_cutoff_is_candidate(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "PAID-BEFORE")
        assert row["target_state"] == TARGET_STATE_CANDIDATE
        assert row["event"] == 1
        assert row["duration_days"] == 35  # 2026-01-01 -> 2026-02-05

    def test_same_day_payment_duration_zero(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "SAME-DAY")
        assert row["target_state"] == TARGET_STATE_CANDIDATE
        assert row["duration_days"] == 0

    def test_paid_after_cutoff_is_censored(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "PAID-AFTER")
        assert row["target_state"] == TARGET_STATE_CENSORED
        assert row["event"] == 0
        assert row["duration_days"] == 60  # 2026-08-01 -> 2026-09-30
        assert row["target_reason"] == "PAID_AFTER_CUTOFF_RECENSORED"

    def test_open_at_cutoff_is_censored(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "OPEN-AT-CUTOFF")
        assert row["target_state"] == TARGET_STATE_CENSORED
        assert row["event"] == 0
        assert row["duration_days"] == 91  # 2026-07-01 -> 2026-09-30

    def test_paid_without_date_is_review(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "PAID-NO-DATE")
        assert row["target_state"] == TARGET_STATE_REVIEW
        assert row["event"] is None or pd.isna(row["event"])
        assert row["target_reason"] == "PAID_WITHOUT_DATE"

    def test_payment_before_invoice_excluded(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "PAY-BEFORE-INVOICE")
        assert row["target_state"] == TARGET_STATE_EXCLUDED_LABEL
        assert row["target_reason"] == "PAYMENT_BEFORE_INVOICE_DATE"

    def test_invoice_after_cutoff_out_of_scope(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "AFTER-CUTOFF")
        assert row["target_state"] == TARGET_STATE_OUT_OF_SCOPE
        assert row["target_reason"] == "INVOICE_DATE_AFTER_CUTOFF"

    def test_unknown_status_review(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "UNKNOWN-STATUS")
        assert row["target_state"] == TARGET_STATE_REVIEW
        assert row["target_reason"] == "PAYMENT_STATUS_UNKNOWN"

    def test_unpaid_with_date_review(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "UNPAID-WITH-DATE")
        assert row["target_state"] == TARGET_STATE_REVIEW
        assert row["target_reason"] == "UNPAID_WITH_DATE_PAID"

    def test_long_delay_not_capped(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "LONG-DELAY")
        assert row["target_state"] == TARGET_STATE_CANDIDATE
        assert row["duration_days"] == int((pd.Timestamp(2020, 6, 1) - pd.Timestamp(2015, 1, 1)).days)
        assert row["duration_days"] > 365

    def test_canonical_conflict_review(self, targets: pd.DataFrame) -> None:
        row = self._state(targets, "CONFLICT")
        assert row["target_state"] == TARGET_STATE_REVIEW
        assert str(row["target_reason"]).startswith("CANONICAL_QUALITY:")

    def test_no_forecast_in_targets(self, targets: pd.DataFrame) -> None:
        sources = set(targets["Source"].astype(str).unique())
        assert "Forecast" not in sources

    def test_legacy_forecast_excluded_from_historical(self, targets: pd.DataFrame) -> None:
        # Legacy + TransType=Forecast n'est pas dans le périmètre T3.
        assert "LEGACY-FC" not in set(targets["Invoice ID"].astype(str))

    def test_validate_passes(self, targets: pd.DataFrame) -> None:
        assert validate_survival_targets(targets, resolve_cutoff_date("2026-09")) == []


class TestValidateCatchesViolations:
    def test_detects_post_cutoff_label(self) -> None:
        targets = pd.DataFrame(
            [
                {
                    "target_id": "x",
                    "canonical_invoice_id": "c",
                    "Source": "Legacy",
                    "Invoice ID": "X",
                    "cutoff_date": pd.Timestamp(2026, 9, 30),
                    "invoice_date": pd.Timestamp(2026, 8, 1),
                    "date_paid": pd.Timestamp(2026, 10, 1),
                    "payment_status_norm": True,
                    "canonical_quality": "OK",
                    "target_state": TARGET_STATE_CANDIDATE,
                    "event": 1.0,
                    "duration_days": 61.0,
                    "target_reason": "PAID_ON_OR_BEFORE_CUTOFF",
                }
            ]
        )
        errors = validate_survival_targets(targets, resolve_cutoff_date("2026-09"))
        assert any("post-clôture" in e for e in errors)

    def test_detects_forecast_source(self) -> None:
        targets = pd.DataFrame(
            [
                {
                    "target_id": "x",
                    "canonical_invoice_id": "c",
                    "Source": "Forecast",
                    "Invoice ID": "X",
                    "cutoff_date": pd.Timestamp(2026, 9, 30),
                    "invoice_date": pd.Timestamp(2026, 8, 1),
                    "date_paid": pd.NaT,
                    "payment_status_norm": False,
                    "canonical_quality": "OK",
                    "target_state": TARGET_STATE_CENSORED,
                    "event": 0.0,
                    "duration_days": 60.0,
                    "target_reason": "OPEN_AT_CUTOFF",
                }
            ]
        )
        errors = validate_survival_targets(targets, resolve_cutoff_date("2026-09"))
        assert any("BR-03" in e for e in errors)


class TestSummaryAndSensitivity:
    def test_summary_counts_states(self) -> None:
        frame = build_historical_frame()
        targets = build_targets_from_historical(frame, "2026-09")
        summary = survival_target_summary(targets, "2026-09")
        metrics = dict(zip(summary["metric"], summary["value"]))
        assert metrics["n_state_CANDIDATE"] >= 3  # PAID-BEFORE + SAME-DAY + LONG-DELAY
        assert metrics["n_state_CENSORED"] >= 2
        assert metrics["n_event_observed"] == metrics["n_state_CANDIDATE"]

    def test_exclusion_breakdown_has_proportions(self) -> None:
        frame = build_historical_frame()
        targets = build_targets_from_historical(frame, "2026-09")
        breakdown = exclusion_breakdown(targets)
        assert {"target_state", "target_reason", "n", "proportion"} <= set(breakdown.columns)
        assert breakdown["proportion"].sum() == pytest.approx(1.0)

    def test_sensitivity_more_cutoffs_more_censored(self) -> None:
        frame = build_historical_frame()
        table = censoring_sensitivity(frame, ["2026-03", "2026-09"])
        early = table[table["cutoff"] == "2026-03"].iloc[0]
        late = table[table["cutoff"] == "2026-09"].iloc[0]
        # Plus de cibles CENSORED à la clôture tardive (factures payées après).
        assert late["n_CENSORED"] >= early["n_CENSORED"]
        # Plus de cibles OUT_OF_SCOPE à la clôture anticipée (factures émises
        # après cette clôture n'y ont pas encore de cible).
        assert early["n_OUT_OF_SCOPE"] >= late["n_OUT_OF_SCOPE"]


class TestAttachPaymentStatus:
    def test_status_joined_at_invoice_level(self) -> None:
        frame = build_historical_frame()
        canonical = build_canonical_invoices(frame)
        merged = attach_invoice_payment_status(canonical, frame)
        assert "payment_status_norm" in merged.columns
        paid = merged[merged["Invoice ID"] == "PAID-BEFORE"]
        assert bool(paid["payment_status_norm"].iloc[0]) is True
        unknown = merged[merged["Invoice ID"] == "UNKNOWN-STATUS"]
        assert pd.isna(unknown["payment_status_norm"].iloc[0])
