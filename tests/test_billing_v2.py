"""Fréquences de facturation via le lecteur et téléchargements par scénario."""
from datetime import date
from decimal import Decimal
from io import BytesIO
from pathlib import Path
import sys
import unittest

import openpyxl
from openpyxl.utils import get_column_letter
import pandas as pd

sys.path[:0] = [str(Path(__file__).resolve().parents[1]), str(Path(__file__).resolve().parent)]
import test_billing as fixtures
from opencell.billing.forecast_generator import generate_forecast
from opencell.billing.workflow import create_download, create_scenario_download


class ScenarioDownloadTests(unittest.TestCase):
    def setUp(self):
        fixtures.ForecastTests.setUp(self)
        self.result = generate_forecast(self.reader, self.referential)

    def test_each_scenario_download_has_one_reference_layout_sheet(self):
        for scenario in ("BC", "MC", "WC"):
            blob, errors = create_scenario_download(self.result, scenario)
            self.assertEqual(errors, [])
            workbook = openpyxl.load_workbook(BytesIO(blob), read_only=False)
            try:
                self.assertEqual(workbook.sheetnames, ["Forecast" + scenario])
                self.assertEqual(workbook["Forecast" + scenario].max_column, 30)
            finally:
                workbook.close()

    def test_scenario_from_full_workbook_matches_regenerated_export(self):
        full, errors = create_download(self.result)
        self.assertEqual(errors, [])

        def cells(blob):
            workbook = openpyxl.load_workbook(BytesIO(blob))
            try:
                sheet = workbook[workbook.sheetnames[0]]
                return workbook.sheetnames, [[(c.value, c.number_format) for c in row] for row in sheet.iter_rows()]
            finally:
                workbook.close()

        for scenario in ("BC", "MC", "WC"):
            derived, derived_errors = create_scenario_download(self.result, scenario, workbook=full)
            rebuilt, rebuilt_errors = create_scenario_download(self.result, scenario)
            self.assertEqual(derived_errors + rebuilt_errors, [])
            self.assertEqual(cells(derived), cells(rebuilt), scenario)


class FrequencyTests(unittest.TestCase):
    """Une année de MRR à 100 / mois, ancrage 01/01 : chaque fréquence facture 1 200 sur l'année."""

    def setUp(self):
        fixtures.ForecastTests.setUp(self)

    def year(self, frequency):
        base = self.reader["data"].loc[self.reader["data"].period == pd.Timestamp("2026-01-01")].copy()
        frames = []
        for i, month in enumerate(pd.date_range("2026-01-01", periods=12, freq="MS")):
            frame = base.copy()
            frame["period"] = month
            frame["period_raw"] = month
            frame["source_column"] = get_column_letter(10 + i)
            frame["source_cell"] = frame.apply(lambda r: get_column_letter(10 + i) + str(r.source_row), axis=1)
            frame.loc[frame.revenue_category == "Licensing", "billing_mode"] = frequency
            frame.loc[frame.revenue_category == "Licensing", "annual_renewal_date"] = pd.Timestamp("2024-01-01")
            frame.loc[frame.revenue_category == "Professional Services", "amount"] = 0
            frames.append(frame)
        self.reader["data"] = pd.concat(frames, ignore_index=True)

    def test_all_frequencies_final_amounts_and_export(self):
        for frequency, length, count in (("Monthly", 1, 12), ("Quarterly", 3, 4), ("Semi-annual", 6, 2), ("Annual", 12, 1)):
            with self.subTest(frequency=frequency):
                fixtures.ForecastTests.setUp(self)
                self.year(frequency)
                result = generate_forecast(self.reader, self.referential)
                self.assertEqual(result["errors"], [])
                self.assertTrue(result["metadata"]["complete"])
                frame = result["forecast_bc"]
                self.assertEqual(len(frame), count)
                self.assertEqual(sum(frame["Base Amount Ex VAT"]), Decimal(1200))
                first = frame.iloc[0]
                self.assertEqual(first["Base Amount Ex VAT"], 100 * length)
                self.assertEqual(first["Amount Inc VAT"], 120 * length)
                self.assertEqual(first["Period start date"], date(2026, 1, 1))
                self.assertEqual(first["source_refs"][-1]["origin"],
                                 "MRR (Monthly)" if length == 1 else "Annual renewal date (MRR)")
                blob, errors = create_download(result)
                self.assertEqual(errors, [])
                wb = openpyxl.load_workbook(BytesIO(blob))
                try:
                    self.assertEqual(wb["ForecastBC"]["Y2"].value, 100 * length)
                    self.assertEqual(wb["ForecastBC"]["P2"].value,
                                     pd.Timestamp("2026-01-01") + pd.offsets.MonthEnd(length))
                finally:
                    wb.close()


if __name__ == "__main__":
    unittest.main()
