from io import BytesIO

import pytest

try:
    import pandas as pd
    import openpyxl
except ImportError:  # pragma: no cover - dépendances optionnelles de l'application
    pd = None
    openpyxl = None

from opencell.billing.mrr_input.export_excel import (
    CALCULATED_COLUMNS,
    CONTROL_COLUMNS,
    GRID_COLUMNS,
    INPUT_COLUMNS,
    export_controls,
    export_csv,
    export_workbook,
)
from opencell.billing.mrr_input.import_excel import import_workbook


pytestmark = pytest.mark.skipif(pd is None or openpyxl is None,
                                reason="pandas/openpyxl requis pour les tests d'export")


def _frame(size: int = 2):
    return pd.DataFrame({
        "_row_id": range(size),
        "Client": [f"Client {i}" for i in range(size)],
        "Projet (code)": ["PRJ" for _ in range(size)],
        "Produit": ["Support" for _ in range(size)],
        "Fréquence": ["Monthly" for _ in range(size)],
        "Mois": ["2026-01" for _ in range(size)],
        "MRR (€)": [100 + i for i in range(size)],
    })


def test_export_workbook_preserves_inputs_and_writes_calculation_formulas():
    blob = export_workbook({"BC": _frame(), "MC": _frame()}, version_id="v1")
    workbook = openpyxl.load_workbook(BytesIO(blob), data_only=False)

    assert set(workbook.sheetnames) == {"Summary", "Board - Forecast", "Sales - Funnel", "_metadata"}
    assert workbook["_metadata"].sheet_state == "hidden"
    metadata = {row[0].value: row[1].value for row in workbook["_metadata"].iter_rows() if row[0].value}
    assert metadata["opening_convention"] == "reference"
    sheet = workbook["Board - Forecast"]
    assert [sheet.cell(4, col).value for col in range(1, 18)] == GRID_COLUMNS
    assert [sheet.cell(5, col).value for col in range(1, 7)] == [
        "Client 0", "PRJ", "Support", "Monthly", "2026-01", 100.0
    ]
    assert all(isinstance(sheet.cell(5, col).value, str)
               and sheet.cell(5, col).value.startswith("=") for col in range(7, 17))
    assert sheet.auto_filter.ref == "A4:Q6"


def test_export_scales_formula_ranges_beyond_two_thousand_rows():
    size = 2001
    blob = export_workbook({"BC": _frame(size), "MC": None})
    workbook = openpyxl.load_workbook(BytesIO(blob), data_only=False, read_only=True)
    formula = workbook["Board - Forecast"]["G2005"].value
    assert "$2005" in formula
    assert "$2000" not in formula
    assert workbook["Board - Forecast"].max_row == size + 4


def test_export_import_round_trip_keeps_scenarios_and_input_columns():
    source = {"BC": _frame(2), "MC": _frame(1)}
    result = import_workbook(export_workbook(source))
    assert result.valid
    assert {row.scenario for row in result.input_rows} == {"BC", "MC"}
    values = {(row.scenario, row.client, row.project_code, row.product,
               row.frequency, str(row.period), float(row.mrr)) for row in result.input_rows}
    assert ("BC", "Client 0", "PRJ", "Support", "Monthly", "2026-01-01", 100.0) in values
    assert ("MC", "Client 0", "PRJ", "Support", "Monthly", "2026-01-01", 100.0) in values


def test_export_csv_and_controls_are_downloadable():
    frame = _frame()
    csv_blob = export_csv(frame, include_calculated=False)
    assert csv_blob.startswith(b"\xef\xbb\xbf")
    assert "Client" in csv_blob.decode("utf-8-sig")
    controls_blob = export_controls(pd.DataFrame([{"controle": "doublons", "valeur": 0}]))
    assert controls_blob.startswith(b"\xef\xbb\xbf")
    assert "doublons" in controls_blob.decode("utf-8-sig")
