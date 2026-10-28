"""Fixtures de test : classeur synthétique, sans dépendance au fichier réel."""

from __future__ import annotations

import sys
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "src") not in sys.path:
    sys.path.insert(0, str(ROOT / "src"))
if str(ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts"))

REVENUE_COLUMNS = [
    "Source",
    "Payment status",
    "Deal status",
    "Sales status",
    "Scenario",
    "TransType",
    "Revenue category",
    "Revenue sub-category",
    "Invoice ID",
    "Invoice date",
    "Date paid",
    "Date payment expected",
    "Due date",
    "Payment terms",
    "End customer",
    "Billable customer",
    "Short code",
    "Long code",
    "Project",
    "Period",
    "Period start date",
    "Period end date",
    "Base Amount Ex VAT",
    "Amount Inc VAT",
]


def _row(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "Source": "Legacy",
        "Payment status": "Paid",
        "Deal status": "Backlog",
        "Sales status": "Won",
        "Scenario": "Sales - Funnel",
        "TransType": "Invoice",
        "Revenue category": "License",
        "Revenue sub-category": "License Enterprise SaaS",
        "Invoice ID": "INV-001",
        "Invoice date": "2026-01-10",
        "Date paid": None,
        "Date payment expected": "2026-02-10",
        "Due date": "2026-02-09",
        "Payment terms": "30 days",
        "End customer": "ALQ",
        "Billable customer": "ALQ",
        "Short code": "SUALQ",
        "Long code": "SUALQ-FR-B2C",
        "Project": "Retail B2C",
        "Period": "2026-01",
        "Period start date": "2026-01-01",
        "Period end date": "2026-01-31",
        "Base Amount Ex VAT": 1000.0,
        "Amount Inc VAT": 1200.0,
    }
    base.update(overrides)
    return base


def build_revenue_frame() -> pd.DataFrame:
    """Données synthétiques avec anomalies plantées et connues."""
    rows = [
        _row(**{"Payment status": "Paid", "Invoice ID": "INV-001", "Date paid": datetime(2026, 2, 5)}),
        _row(**{"Payment status": "Paid", "Invoice ID": "INV-001", "Date paid": datetime(2026, 2, 5)}),  # doublon exact
        _row(
            **{
                "Source": "Pennylane",
                "Payment status": "Unpaid",
                "Scenario": "Board - Forecast",
                "Invoice ID": "INV-002",
                "Invoice date": "2026-01-12",
                "Date paid": None,
            }
        ),
        _row(
            **{
                "Source": "Forecast",
                "Payment status": "Unpaid",
                "Invoice ID": "INV-003",
                "Invoice date": "2026-11-01",
                "TransType": "Forecast",
            }
        ),
        _row(
            **{
                "Source": "Forecast",
                "Payment status": "False",
                "Scenario": "Board - Forecast",
                "Invoice ID": "INV-004",
                "Invoice date": "2026-12-01",
                "TransType": "Forecast",
                "Revenue category": "Services",
            }
        ),
        _row(**{"Payment status": "Maybe", "Invoice ID": "INV-005"}),  # inconnu
        _row(**{"Payment status": "", "Invoice ID": "INV-006"}),  # vide
        _row(
            **{
                "Source": "Pennylane",
                "Payment status": "TRUE",
                "Scenario": "Board - Forecast",
                "TransType": "Accrual",
                "Invoice ID": "INV-007",
            }
        ),
        _row(
            **{
                "Payment status": "Unpaid",
                "TransType": "Credit note",
                "Invoice ID": "INV-008",
                "Base Amount Ex VAT": -500.0,
                "Amount Inc VAT": -600.0,
            }
        ),
        _row(
            **{
                "Source": "",
                "Payment status": "Paid",
                "Invoice ID": "INV-009",
                "Invoice date": 45123,  # série Excel = 2023-07-16
            }
        ),
        _row(  # même Invoice ID que la ligne 3, scénario différent
            **{
                "Source": "Pennylane",
                "Payment status": None,
                "Scenario": "Sales - Funnel",
                "Invoice ID": "INV-002",
                "Invoice date": "2026-01-12",
            }
        ),
    ]
    frame = pd.DataFrame(rows, columns=REVENUE_COLUMNS)
    return frame


def build_query_frame(revenue: pd.DataFrame) -> pd.DataFrame:
    """Query1 : mêmes colonnes métier + champs dérivés, une ligne de moins."""
    query = revenue.iloc[:-1].copy()
    query["Key"] = query["Invoice ID"].astype("string") + "|" + query["Scenario"].astype("string")
    query["Aging Bucket"] = "0-30"
    query["Days Past Due"] = 0
    query = query.drop(columns=["Sales status"])
    return query


@pytest.fixture
def revenue_frame() -> pd.DataFrame:
    return build_revenue_frame()


@pytest.fixture
def synthetic_workbook(tmp_path: Path) -> Path:
    revenue = build_revenue_frame()
    query = build_query_frame(revenue)
    path = tmp_path / "synthetic_revenue.xlsx"
    with pd.ExcelWriter(path, engine="openpyxl") as writer:
        revenue.to_excel(writer, sheet_name="Revenue_database", index=False)
        query.to_excel(writer, sheet_name="Query1", index=False)
    return path
