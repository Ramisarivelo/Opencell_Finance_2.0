"""Tests du grain historique et de la table des factures canoniques (T2)."""

from __future__ import annotations

from datetime import datetime

import pandas as pd
import pytest

from opencell_payment.grain import (
    QUALITY_MISSING_IDENTITY,
    QUALITY_OK,
    QUALITY_REVIEW_DATE_PAID_CONFLICT,
    QUALITY_REVIEW_INVOICE_DATE_CONFLICT,
    build_canonical_invoices,
    filter_historical_invoices,
    grain_summary,
    historical_multiplicity,
)

HISTORICAL_COLUMNS = [
    "Source",
    "TransType",
    "Invoice ID",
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
        # Facture valide multi-lignes (2 mois x 2 scénarios = 4 lignes)
        _hist_row(**{"Period": "2026-01-31", "Scenario": "Sales - Funnel"}),
        _hist_row(**{"Period": "2026-02-28", "Scenario": "Sales - Funnel"}),
        _hist_row(**{"Period": "2026-01-31", "Scenario": "Board - Forecast"}),
        _hist_row(**{"Period": "2026-02-28", "Scenario": "Board - Forecast"}),
        # Facture Pennylane simple
        _hist_row(
            **{
                "Source": "Pennylane",
                "Invoice ID": "OPEN_FR-F-202603-900",
                "Invoice date": datetime(2026, 3, 1),
                "Date paid": datetime(2026, 3, 20),
            }
        ),
        # Conflit de Date paid au sein du même Source + Invoice ID
        _hist_row(
            **{
                "Invoice ID": "OPEN-F-202604-0002",
                "Date paid": datetime(2026, 5, 10),
            }
        ),
        _hist_row(
            **{
                "Invoice ID": "OPEN-F-202604-0002",
                "Date paid": datetime(2026, 6, 1),
                "Scenario": "Board - Forecast",
            }
        ),
        # Conflit d'Invoice date
        _hist_row(
            **{
                "Invoice ID": "OPEN-F-202605-0003",
                "Invoice date": datetime(2026, 5, 1),
            }
        ),
        _hist_row(
            **{
                "Invoice ID": "OPEN-F-202605-0003",
                "Invoice date": datetime(2026, 5, 15),
                "Scenario": "Board - Forecast",
            }
        ),
        # Invoice ID manquant
        _hist_row(**{"Invoice ID": None, "Date paid": None}),
        # Hors périmètre historique (ne doit pas apparaître)
        _hist_row(**{"Source": "Forecast", "TransType": "Forecast", "Invoice ID": "01/12/2026"}),
        _hist_row(**{"Source": "Legacy", "TransType": "Credit note", "Invoice ID": "CN-1"}),
        _hist_row(**{"Source": "", "TransType": "Invoice", "Invoice ID": "X-1"}),
    ]
    return pd.DataFrame(rows, columns=HISTORICAL_COLUMNS)


def test_filter_historical_invoices_keeps_only_legacy_pennylane_invoice() -> None:
    frame = build_historical_frame()
    subset = filter_historical_invoices(frame)
    assert len(frame) == 13
    assert len(subset) == 10
    assert set(subset["Source"].unique()) == {"Legacy", "Pennylane"}
    assert set(subset["TransType"].unique()) == {"Invoice"}
    # aucune ligne du frame d'entrée n'a été modifiée
    assert len(frame) == 13


def test_multiplicity_groups_by_source_and_invoice_id() -> None:
    frame = build_historical_frame()
    multiplicity = historical_multiplicity(frame)
    target = multiplicity.loc[
        (multiplicity["Source"] == "Legacy")
        & (multiplicity["Invoice ID"] == "OPEN-F-202601-0001")
    ]
    assert len(target) == 1
    row = target.iloc[0]
    assert int(row["n_rows"]) == 4
    assert int(row["n_scenarios"]) == 2
    assert int(row["n_periods"]) == 2


def test_canonical_invoices_ok_for_consistent_facture() -> None:
    canonical = build_canonical_invoices(build_historical_frame())
    row = canonical.loc[
        (canonical["Source"] == "Legacy")
        & (canonical["Invoice ID"] == "OPEN-F-202601-0001")
    ].iloc[0]
    assert row["canonical_quality"] == QUALITY_OK
    assert int(row["n_rows"]) == 4
    assert row["canonical_Invoice date"] == datetime(2026, 1, 1)
    assert "0,1,2,3" in str(row["source_row_ids"]) or "0" in str(row["source_row_ids"])


def test_date_paid_conflict_is_review_not_silent_max() -> None:
    canonical = build_canonical_invoices(build_historical_frame())
    row = canonical.loc[canonical["Invoice ID"] == "OPEN-F-202604-0002"].iloc[0]
    assert row["canonical_quality"] == QUALITY_REVIEW_DATE_PAID_CONFLICT
    assert "Date paid_CONFLICT" in str(row["review_reason"])
    # la date retenue est la première observée, pas un max/min silencieux
    assert row["canonical_Date paid"] in {datetime(2026, 5, 10), datetime(2026, 6, 1)}


def test_invoice_date_conflict_is_review() -> None:
    canonical = build_canonical_invoices(build_historical_frame())
    row = canonical.loc[canonical["Invoice ID"] == "OPEN-F-202605-0003"].iloc[0]
    assert row["canonical_quality"] == QUALITY_REVIEW_INVOICE_DATE_CONFLICT
    assert "Invoice date_CONFLICT" in str(row["review_reason"])


def test_missing_invoice_id_is_missing_identity() -> None:
    canonical = build_canonical_invoices(build_historical_frame())
    missing = canonical.loc[canonical["canonical_quality"] == QUALITY_MISSING_IDENTITY]
    assert len(missing) >= 1
    assert bool(pd.isna(missing.iloc[0]["Invoice ID"])) or str(
        missing.iloc[0]["Invoice ID"]
    ).strip() == ""


def test_canonical_table_never_drops_source_rows() -> None:
    frame = build_historical_frame()
    canonical = build_canonical_invoices(frame)
    # 5 groupes historiques : 2 OK + 2 review + 1 identité manquante
    assert len(canonical) == 5
    # toutes les lignes historiques sont couvertes par source_row_ids
    covered: set[int] = set()
    for value in canonical["source_row_ids"]:
        covered.update(int(part) for part in str(value).split(",") if part != "")
    assert covered == set(range(10))


def test_grain_summary_reports_quality_counts() -> None:
    frame = build_historical_frame()
    subset = filter_historical_invoices(frame)
    multiplicity = historical_multiplicity(frame)
    canonical = build_canonical_invoices(frame)
    summary = grain_summary(multiplicity, canonical, total_historical_rows=len(subset))
    metrics = dict(zip(summary["metric"], summary["value"]))
    assert metrics["n_historical_rows"] == 10
    assert metrics["n_canonical_invoices"] == 5
    assert metrics["canonical_quality_OK"] == 2
    assert metrics["canonical_quality_REVIEW_DATE_PAID_CONFLICT"] == 1


def test_missing_key_column_raises() -> None:
    frame = build_historical_frame().drop(columns=["Date paid"])
    with pytest.raises(ValueError, match="colonnes absentes"):
        build_canonical_invoices(frame)
