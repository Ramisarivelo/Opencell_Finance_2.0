"""Lecteur MRR, générateur et export Excel (moteur forecast_engine)."""
from __future__ import annotations

from datetime import datetime
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import os
import sys
import tempfile
import unittest
import shutil
from uuid import uuid4
import zipfile
import xml.etree.ElementTree as ET

import openpyxl
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from opencell.billing.mrr_reader import (load_mrr, normalize_columns, detect_scenarios,
                                validate_numeric_fields, validate_dates, read_recap)


def fixture(path: Path, prefix: str = "2608") -> None:
    """Small three-scenario report: six source roles and a distinct PS row."""
    wb = openpyxl.Workbook()
    wb.active.title = "Recap"
    for name in (f"{prefix}_BaseCase", f"{prefix}_MidCase", f"{prefix}_WorstCase"):
        s = wb.create_sheet(name)
        s.append([name.split("_")[1], None, None, "Deal Status", "Project Code",
                  "Project Name", "Revenue \nsub-category", "Billing Mode",
                  "Annual renewal date", datetime(2026, 1, 1), datetime(2026, 2, 1),
                  None, "FY26"])
        s["A3"] = "LICENSING"
        for i, block in enumerate(("Opening MRR", "Churn", "Downsell", "Upsell", "New", "Closing MRR")):
            header = 5 + 3 * i
            s.cell(header, 2, block)
            values = ["Client A", "Backlog", "SUAAA-FR-A", "Projet A", "Advanced Support", "Monthly", None, 100, 120]
            for c, value in enumerate(values, 3):
                s.cell(header + 1, c, value)
        s["A23"] = "REVENUE"
        s["B25"] = "Total"
        s["C26"] = "Client A"
        s["J26"] = 999999
        s["B28"] = "Licensing"
        s["C29"] = "Client A"
        s["J29"] = 999999
        s["B31"] = "Professional services"
        s["C32"] = "Client A"
        s["J32"] = 25
        s["K32"] = 0
    wb.save(path)
    wb.close()


class ReaderTests(unittest.TestCase):
    def setUp(self):
        # mkdir with normal inherited ACLs also works in restricted Windows runs.
        root = Path(os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir())).resolve()
        directory = root / ("mrr-test-" + uuid4().hex)
        directory.mkdir()
        def cleanup():
            if directory.resolve().parent != root:
                raise RuntimeError("Unexpected test temporary directory")
            shutil.rmtree(directory)
        self.addCleanup(cleanup)
        self.path = directory / "mrr.xlsx"
        fixture(self.path)

    def edit(self, callback):
        wb = openpyxl.load_workbook(self.path)
        callback(wb)
        wb.save(self.path)
        wb.close()

    def codes(self, result):
        return {i["code"] for i in result["errors"] + result["warnings"]}

    def test_valid_report_and_no_summary_double_count(self):
        r = load_mrr(self.path)
        self.assertEqual(r["errors"], [])
        self.assertEqual(len(r["data"]), 42)
        self.assertEqual(len(r["raw_data"]), 21)
        self.assertEqual(r["metadata"]["scenarios"], ["BC", "MC", "WC"])
        self.assertNotIn(999999, r["data"]["amount"].tolist())
        self.assertEqual(str(r["data"]["amount"].dtype), "Float64")
        self.assertIn(str(r["data"]["period"].dtype), {"datetime64[ns]", "datetime64[us]"})  # pandas 2 / 3
        self.assertEqual(r["metadata"]["client_count"], 1)
        self.assertEqual(r["metadata"]["project_count"], 1)

    def test_billing_start_date_column_and_closing_month(self):
        def add(wb):
            for sheet in wb.worksheets[1:]:
                sheet["N1"] = "Billing start date"
                for row in (6, 9, 12, 15, 18, 21):
                    sheet.cell(row, 14, datetime(2025, 12, 15))
        self.edit(add)
        r = load_mrr(self.path)
        self.assertEqual(r["errors"], [])
        self.assertEqual(r["metadata"]["closing_month"], "2026-08-01")
        licensing = r["data"][r["data"].revenue_category == "Licensing"]
        self.assertTrue((licensing["billing_start_date"] == pd.Timestamp("2025-12-15")).all())

    def test_source_unchanged_and_deterministic(self):
        before = self.path.read_bytes()
        a, b = load_mrr(self.path), load_mrr(self.path)
        self.assertEqual(before, self.path.read_bytes())
        self.assertEqual(a["metadata"]["source_sha256"], sha256(before).hexdigest())
        pd.testing.assert_frame_equal(a["data"], b["data"])

    def test_file_absent(self):
        r = load_mrr(self.path.with_name("absent.xlsx"))
        self.assertIn("FILE_NOT_FOUND", self.codes(r))
        self.assertFalse(r["metadata"]["valid"])

    def test_wrong_extension(self):
        self.assertIn("INVALID_EXTENSION", self.codes(load_mrr("data.csv")))

    def test_invalid_path_type(self):
        self.assertIn("FILE_UNREADABLE", self.codes(load_mrr(None)))

    def test_corrupt_file(self):
        self.path.write_bytes(b"Not an XLSX")
        r = load_mrr(self.path)
        self.assertIn("INVALID_WORKBOOK", self.codes(r))
        self.assertNotIn("Traceback", str(r["errors"]))

    def test_missing_scenario_retains_others(self):
        self.edit(lambda w: w.remove(w["2608_MidCase"]))
        r = load_mrr(self.path)
        self.assertIn("MISSING_SCENARIO", self.codes(r))
        self.assertEqual(len(r["data"]), 28)

    def test_missing_all_scenarios(self):
        self.edit(lambda w: [w.remove(w[n]) for n in list(w.sheetnames) if n != "Recap"])
        r = load_mrr(self.path)
        self.assertIn("NO_DATA", self.codes(r))
        self.assertTrue(r["data"].empty)

    def test_duplicate_scenario_is_error(self):
        self.edit(lambda w: setattr(w.copy_worksheet(w["2608_BaseCase"]), "title", "Base Case"))
        r = load_mrr(self.path)
        self.assertIn("DUPLICATE_SCENARIO", self.codes(r))
        self.assertEqual(len(r["data"]), 56)

    def test_unknown_sheet_is_visible(self):
        self.edit(lambda w: w.create_sheet("Personal notes"))
        self.assertIn("IGNORED_SHEET", self.codes(load_mrr(self.path)))

    def test_recap_absent_warning(self):
        self.edit(lambda w: w.remove(w["Recap"]))
        r = load_mrr(self.path)
        self.assertIn("MISSING_RECAP", self.codes(r))
        self.assertEqual(r["errors"], [])

    def test_recap_read_preserved_across_load(self):
        self._write_recap_sheet()
        r = load_mrr(self.path)
        recap = r["recap"]
        self.assertTrue(recap["available"])
        for code in ("BC", "MC", "WC"):
            self.assertIn(code, recap["scenarios"])
        bc = recap["scenarios"]["BC"]
        self.assertEqual(bc["name"], "Base case")
        self.assertEqual(bc["closing"], "2026-07")
        self.assertEqual(tuple(bc["periods"]), ("ytd", "fy26", "fy27"))
        self.assertEqual(bc["metrics"]["Net MRR"]["ytd"], 444.5804600000001)
        self.assertEqual(bc["metrics"]["Net MRR"]["fy26"], 551.43443)
        self.assertEqual(bc["metrics"]["Net MRR"]["fy27"], 675.18366)
        self.assertAlmostEqual(bc["metrics"]["Revenue"]["ytd"], 4000.85321, places=2)
        self.assertEqual(bc["metrics"]["Churn"]["ytd"], -37.0)

    def _write_recap_sheet(self):
        wb = openpyxl.load_workbook(self.path)
        try:
            if "Recap" in wb.sheetnames:
                wb.remove(wb["Recap"])
            sheet = wb.create_sheet("Recap")

            def block(start, label, net_mrr, revenue=4000.8532099999998):
                rows = [
                    (None, label, None, "FY23 A", None, "FY24 A", None, "FY25 A", None, "FY26 YTD",
                     None, "FY26 F", None, "FY27 P", None, "FY26 P", None, None, None, "FY26 F"),
                    (None, "Net MRR", None, None, None, None, None, None, None, net_mrr[0],
                     None, net_mrr[1], None, net_mrr[2], None, None, None, None, None, None),
                    (None, None, None, None, None, None, None, None, None, None, None, None, None, None,
                     None, None, None, None, None, datetime(2026, 7, 1)),
                    (None, None, "Carry-over", None, None, None, None, None, None, 528.3223300000001,
                     None, 528.3223300000001, None, 551.43443, None, None, None, None, None, None),
                    (None, "Revenue", None, None, None, None, None, None, None, revenue,
                     None, None, None, None, None, None, None, None, None, None),
                    (None, None, "Churn", None, None, None, None, None, None, -37.0,
                     None, -37.0, None, -10.333, None, None, None, None, None, None),
                    (None, None, "Downsell", None, None, None, None, None, None, -88.62996,
                     None, None, None, None, None, None, None, None, None, None),
                    (None, None, "Upsell", None, None, None, None, None, None, 18.20709,
                     None, None, None, None, None, None, None, None, None, None),
                    (None, None, "New", None, None, None, None, None, None, 23.681,
                     None, None, None, None, None, None, None, None, None, None),
                    (None, None, "Licensing", None, None, None, None, None, None, 3833.29072,
                     None, None, None, None, None, None, None, None, None, None),
                    (None, None, "Services", None, None, None, None, None, None, 167.56249,
                     None, None, None, None, None, None, None, None, None, None),
                ]
                for i, row in enumerate(rows, start):
                    for col, value in enumerate(row, 1):
                        if value is not None:
                            sheet.cell(i, col, value)

            block(1, "Base case", (444.5804600000001, 551.43443, 675.18366))
            block(17, "Worst case", (444.5804600000001, 513.43443, 563.00666))
            block(31, "Mid case", (444.5804600000001, 528.43443, 650.3116600000001))
            wb.save(self.path)
            wb.close()
        except Exception:
            if not wb.closed:
                wb.close()
            raise

    def test_missing_required_column(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["G1"], "value", None))
        r = load_mrr(self.path)
        self.assertIn("MISSING_COLUMN", self.codes(r))
        self.assertIn("UNMAPPED_COLUMN_DATA", self.codes(r))
        self.assertEqual(len(r["raw_data"]), 21)

    def test_duplicate_dimension_column(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["F1"], "value", "Project Code"))
        self.assertIn("DUPLICATE_COLUMN", self.codes(load_mrr(self.path)))

    def test_normalized_headers_and_original_mapping(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["G1"], "value", " \ufeffREVENUE\u00a0SUB-CATEGORY\u200b "))
        r = load_mrr(self.path)
        self.assertEqual(r["errors"], [])
        mapping = r["metadata"]["sheet_details"]["2608_BaseCase"]["column_mapping"]
        self.assertTrue(any(m["normalized"] == "revenue_subcategory" and "\ufeff" in m["original"] for m in mapping if isinstance(m["original"], str)))

    def test_normalize_columns_copy_duplicate_and_empty(self):
        source = pd.DataFrame([[1, 2, 3]], columns=[" Project Code ", "PROJECT CODE", None])
        result, mapping = normalize_columns(source)
        self.assertEqual(list(result.columns), ["project_code", "project_code__2", "unnamed_3"])
        self.assertEqual(source.columns[0], " Project Code ")
        self.assertEqual(len(mapping), 3)

    def test_scenario_name_normalization(self):
        self.assertEqual(detect_scenarios([" 2608_base CASE ", "MidCase", "Worst_Case", "NotBaseCase"]),
                         {" 2608_base CASE ": "BC", "MidCase": "MC", "Worst_Case": "WC"})

    def test_scenario_title_conflict(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["A1"], "value", "Worst case"))
        self.assertIn("SCENARIO_CONFLICT", self.codes(load_mrr(self.path)))

    def test_invalid_period_retains_observations(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J1"], "value", "31/02/2026"))
        r = load_mrr(self.path)
        self.assertIn("INVALID_PERIOD_HEADER", self.codes(r))
        self.assertEqual(r["data"]["period"].isna().sum(), 7)
        self.assertEqual(len(r["data"]), 42)

    def test_duplicate_and_unordered_periods(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J1"], "value", datetime(2026, 2, 1)))
        self.assertIn("DUPLICATE_PERIOD", self.codes(load_mrr(self.path)))
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J1"], "value", datetime(2026, 3, 1)))
        self.assertIn("UNSORTED_PERIODS", self.codes(load_mrr(self.path)))

    def test_invalid_renewal_and_annual_missing(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["I6"], "value", "31/02/2026"))
        self.assertIn("INVALID_DATE", self.codes(load_mrr(self.path)))
        self.assertEqual(validate_dates(pd.DataFrame([dict(billing_mode="Annual", annual_renewal_date=None)]))[0]["code"], "MISSING_RENEWAL_DATE")

    def test_four_modes_supported_without_dates_generated(self):
        def edit(w):
            s = w["2608_BaseCase"]
            for row, mode in [(6, "Annual"), (9, "Quarterly"), (12, "Semi-annual"), (15, "Monthly")]:
                s.cell(row, 8, mode)
                if mode == "Annual":
                    s.cell(row, 9, datetime(2024, 7, 12))
        self.edit(edit)
        r = load_mrr(self.path)
        self.assertNotIn("UNKNOWN_BILLING_MODE", self.codes(r))
        self.assertNotIn("MISSING_RENEWAL_DATE", self.codes(r))
        self.assertNotIn("invoice_date", r["data"].columns)

    def test_invalid_amount_not_zero(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J6"], "value", "abc"))
        r = load_mrr(self.path)
        self.assertIn("INVALID_AMOUNT", self.codes(r))
        cell = r["data"].query("scenario == 'BC' and source_cell == 'J6'").iloc[0]
        self.assertTrue(pd.isna(cell["amount"]))
        self.assertEqual(cell["amount_raw"], "abc")
        totals = [t for t in r["metadata"]["monthly_totals"] if t["scenario"] == "BC" and t["source_block"] == "Opening" and t["period"] == "2026-01-01"]
        self.assertIsNone(totals[0]["amount"])

    def test_numeric_bool_inf_rejected(self):
        for value in [True, float("inf"), "12 EUR", "1 234,50"]:
            frame = pd.DataFrame([dict(amount_raw=value, source_block="Opening")])
            self.assertEqual(validate_numeric_fields(frame)[0]["code"], "INVALID_AMOUNT")

    def test_missing_amount_and_zero_distinct(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J6"], "value", None))
        r = load_mrr(self.path)
        self.assertIn("MISSING_AMOUNT", self.codes(r))
        self.assertEqual(len(r["data"]), 42)
        self.assertEqual(r["data"].query("source_block == 'Professional Services' and source_column == 'K'")["amount"].tolist(), [0, 0, 0])

    def test_missing_customer_keeps_row(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["C6"], "value", None))
        r = load_mrr(self.path)
        self.assertIn("MISSING_VALUE", self.codes(r))
        self.assertEqual(len(r["raw_data"]), 21)
        for invalid in ["-", "N/A", 123]:
            self.edit(lambda w: setattr(w["2608_BaseCase"]["C6"], "value", invalid))
            self.assertIn("INVALID_IDENTIFIER", self.codes(load_mrr(self.path)))

    def test_unknown_mode_and_movement(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["H6"], "value", "Weekly"))
        self.edit(lambda w: setattr(w["2608_BaseCase"]["B8"], "value", "Churnn"))
        r = load_mrr(self.path)
        self.assertIn("UNKNOWN_BILLING_MODE", self.codes(r))
        self.assertIn("UNKNOWN_BLOCK", self.codes(r))
        self.assertIn("Churnn", r["data"]["source_block"].values)

    def test_duplicate_rows_preserved(self):
        def edit(w):
            s = w["2608_BaseCase"]
            for col in range(3, 12):
                s.cell(7, col, s.cell(6, col).value)
        self.edit(edit)
        r = load_mrr(self.path)
        self.assertIn("DUPLICATE_DIMENSIONS", self.codes(r))
        self.assertIn("BLOCK_SIZE_MISMATCH", self.codes(r))
        self.assertEqual(len(r["data"]), 44)

    def test_unusual_signs_not_changed(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J21"], "value", -12))
        r = load_mrr(self.path)
        self.assertIn("NEGATIVE_CLOSING", self.codes(r))
        self.assertIn("UNUSUAL_SIGN", self.codes(r))
        self.assertEqual(r["data"].query("scenario == 'BC' and source_cell == 'J21'")["amount"].iloc[0], -12)

    def test_formula_without_cache(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J21"], "value", "=J6+J9+J12+J15+J18"))
        r = load_mrr(self.path)
        self.assertIn("MISSING_FORMULA_CACHE", self.codes(r))
        cell = r["data"].query("scenario == 'BC' and source_cell == 'J21'").iloc[0]
        self.assertEqual(cell["source_formula"], "=J6+J9+J12+J15+J18")
        self.assertTrue(pd.isna(cell["amount"]))

    def test_formula_with_cache(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J21"], "value", "=100+23"))
        with zipfile.ZipFile(self.path) as z:
            members = {n: z.read(n) for n in z.namelist()}
        ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        tree = ET.fromstring(members["xl/worksheets/sheet2.xml"])
        tree.find(".//s:c[@r='J21']/s:v", ns).text = "123"
        members["xl/worksheets/sheet2.xml"] = ET.tostring(tree)
        with zipfile.ZipFile(self.path, "w", zipfile.ZIP_DEFLATED) as z:
            for n, content in members.items():
                z.writestr(n, content)
        r = load_mrr(self.path)
        self.assertNotIn("MISSING_FORMULA_CACHE", self.codes(r))
        self.assertEqual(r["data"].query("scenario == 'BC' and source_cell == 'J21'")["amount"].iloc[0], 123)

    def test_excel_error(self):
        self.edit(lambda w: setattr(w["2608_BaseCase"]["J6"], "value", "#DIV/0!"))
        self.assertIn("EXCEL_ERROR", self.codes(load_mrr(self.path)))

    def test_ps_no_invented_dimensions(self):
        r = load_mrr(self.path)
        ps = r["data"].query("source_block == 'Professional Services'")
        self.assertTrue(ps["billing_mode"].isna().all())
        self.assertTrue(ps["project_code"].isna().all())


class RealWorkbookTests(unittest.TestCase):
    def test_actual_mrr(self):
        path = Path(os.environ.get("MRR_REAL_FILE", Path(__file__).resolve().parents[1] / "MRR" / "Opencell_MRR.xlsx"))
        if not path.is_file():
            self.skipTest("MRR réel absent ; définir MRR_REAL_FILE pour le test d’intégration.")
        before = sha256(path.read_bytes()).hexdigest()
        result = load_mrr(path)
        self.assertEqual(result["errors"], [])
        self.assertEqual(sha256(path.read_bytes()).hexdigest(), before)
        self.assertEqual(len(result["data"]), 51900)
        self.assertEqual(len(result["raw_data"]), 2076)
        self.assertEqual(result["metadata"]["client_count"], 30)
        self.assertEqual(len(result["metadata"]["periods"]), 25)
        self.assertFalse(result["data"]["amount"].isna().any())
        expected = {"BC": 113, "MC": 110, "WC": 108}
        for scenario, count in expected.items():
            opening = result["data"].query("scenario == @scenario and source_block == 'Opening'")
            self.assertEqual(len(opening), count * 25)
        self.assertEqual(result["data"].query("scenario == 'BC' and source_cell == 'J588'")["amount"].iloc[0], 21000)
        self.assertEqual(result["data"].query("scenario == 'BC' and source_cell == 'J588'")["source_formula"].iloc[0], "=J13+J128+J243+J358+J473")


class ForecastTests(unittest.TestCase):
    """Moteur via le lecteur : fixture clôturée en 12/2025, Client A mensuel à 100, PS 25 en janvier."""

    def setUp(self):
        from opencell.billing.referential import load_referential
        from referential_fixture import referential_bytes
        self.directory = Path(os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir())).resolve() / ("forecast-" + uuid4().hex)
        self.directory.mkdir()
        self.addCleanup(shutil.rmtree, self.directory)
        path = self.directory / "mrr.xlsx"
        fixture(path, prefix="2512")
        wb = openpyxl.load_workbook(path)
        for sheet in wb.worksheets[1:]:
            for row in (6, 9, 12, 15, 18, 21):
                for col in (10, 11):
                    sheet.cell(row, col, 100 if row in (6, 21) else 0)
        wb.save(path)
        wb.close()
        self.reader = load_mrr(path)
        self.referential = load_referential(referential_bytes(), "referentiel_test.xlsx")

    def generate(self, **kwargs):
        from opencell.billing.forecast_generator import generate_forecast
        referential = kwargs.pop("referential", self.referential)
        return generate_forecast(self.reader, referential, **kwargs)

    def licensing(self, month):
        data = self.reader["data"]
        return (data.scenario == "BC") & (data.period == pd.Timestamp(month)) & (data.revenue_category == "Licensing")

    def test_minimal_three_scenarios_final_values(self):
        from decimal import Decimal
        from datetime import date
        result = self.generate()
        self.assertEqual(result["errors"], [])
        self.assertTrue(result["metadata"]["complete"])
        self.assertEqual(result["metadata"]["closing_month"], "2025-12-01")
        self.assertEqual(result["metadata"]["generated_rows"], 9)
        for scenario in ("bc", "mc", "wc"):
            frame = result["forecast_" + scenario]
            self.assertEqual(len(frame), 3)
            self.assertEqual(set(frame.scenario), {scenario.upper()})
            self.assertEqual(set(frame.status), {"READY"})
            self.assertEqual(sum(frame["Base Amount Ex VAT"]), Decimal("225"))
            self.assertEqual(sum(frame["Amount VAT"]), Decimal("45"))
            self.assertEqual(sum(frame["Amount Inc VAT"]), Decimal("270"))
            feb = frame.loc[(frame["Period start date"] == date(2026, 2, 1)) & (frame["Long code"] == "SUAAA-FR-A")].iloc[0]
            self.assertEqual(feb["Period end date"], date(2026, 2, 28))
            self.assertEqual(feb["Date payment expected"], date(2026, 3, 3))
            self.assertEqual(feb["Billable customer"], "Client A SA")
            self.assertEqual(feb["Sales status"], "Carry-over")
            self.assertEqual(feb["source_refs"][0]["row"], 21)
            self.assertEqual(feb["source_refs"][0]["role"], "Closing")
            service = frame.loc[frame["Long code"] == "SEAAA-FR-PS"].iloc[0]
            self.assertEqual(service["Project"], "Services 2026")
            self.assertEqual(service["Base Amount Ex VAT"], Decimal("25.00"))
        self.assertEqual(len(result["decisions"]), 12)  # dont 3 décisions PS sans montant en février

    def test_independence_and_determinism(self):
        from copy import deepcopy
        before = deepcopy(self.reader)
        first, second = self.generate(), self.generate()
        pd.testing.assert_frame_equal(first["forecast_bc"], second["forecast_bc"])
        pd.testing.assert_frame_equal(self.reader["data"], before["data"])
        self.assertEqual(self.reader["warnings"], before["warnings"])

    def test_forced_closing_limits_the_horizon(self):
        from datetime import date
        result = self.generate(closing="2026-01")
        self.assertEqual(result["metadata"]["closing_month"], "2026-01-01")
        self.assertEqual(list(result["forecast_bc"]["Period start date"]), [date(2026, 2, 1)])
        self.assertIn("INVALID_CLOSING", {e["code"] for e in self.generate(closing="pas une date")["errors"]})

    def test_annual_anchor_day_through_reader(self):
        from decimal import Decimal
        from datetime import date
        data = self.reader["data"]
        data.loc[data.revenue_category == "Licensing", "billing_mode"] = "Annual"
        data.loc[data.revenue_category == "Licensing", "annual_renewal_date"] = pd.Timestamp("2025-02-15")
        result = self.generate()
        licence = result["forecast_bc"].loc[result["forecast_bc"]["Long code"] == "SUAAA-FR-A"]
        self.assertEqual(list(licence["Invoice date"]), [date(2026, 2, 15)])
        self.assertEqual(licence.iloc[0]["Base Amount Ex VAT"], Decimal("1200.00"))
        self.assertEqual(licence.iloc[0]["Period end date"], date(2027, 2, 14))
        statuses = result["decisions"].loc[(result["decisions"].scenario == "BC")
                                           & (result["decisions"].project_code == "SUAAA-FR-A")]
        self.assertEqual(dict(zip(statuses.period, statuses.status)), {date(2026, 1, 1): "NOT_DUE", date(2026, 2, 1): "READY"})

    def test_downsell_split_publishes_negative_part(self):
        from decimal import Decimal
        data = self.reader["data"]
        mask = self.licensing("2026-02-01")
        data.loc[mask, "amount"] = data.loc[mask, "source_block"].map({"Opening": 100, "Downsell": -50, "Closing": 50}).fillna(0).values
        result = self.generate()
        feb = result["forecast_bc"].loc[result["forecast_bc"]["Long code"] == "SUAAA-FR-A"].tail(2)
        self.assertEqual(dict(zip(feb["Sales status"], feb["Base Amount Ex VAT"])),
                         {"Carry-over": Decimal("100.00"), "Downsell": Decimal("-50.00")})
        self.assertTrue(result["metadata"]["complete"])

    def test_without_referential_alerts_in_ht_and_blocks_in_strict(self):
        ht = self.generate(referential=None)
        self.assertEqual(ht["errors"], [])
        self.assertTrue(ht["metadata"]["complete"])
        self.assertEqual(set(ht["forecast_bc"].status), {"INCOMPLETE"})
        self.assertTrue(ht["forecast_bc"]["VAT rate"].isna().all())
        self.assertTrue(ht["forecast_bc"]["Billable customer"].isna().all())
        self.assertIn("CUSTOMER_UNKNOWN", {w["code"] for w in ht["warnings"]})
        strict = self.generate(referential=None, allow_incomplete=False)
        self.assertFalse(strict["metadata"]["complete"])
        self.assertEqual(strict["metadata"]["generated_rows"], 0)
        self.assertIn("CUSTOMER_UNKNOWN", {e["code"] for e in strict["errors"]})

    def test_referential_errors_prevent_completion(self):
        from opencell.billing.referential import load_referential
        from referential_fixture import referential_bytes
        broken = load_referential(referential_bytes(clients=[{"Client v2": "Client A", "VAT rate": "beaucoup"}]))
        result = self.generate(referential=broken)
        self.assertIn("REFERENTIAL_VALUE", {e["code"] for e in result["errors"]})
        self.assertFalse(result["metadata"]["complete"])

    def test_empty_has_stable_schema(self):
        from opencell.billing.forecast_generator import FORECAST_COLUMNS
        self.reader["data"] = self.reader["data"].iloc[:0]
        result = self.generate()
        self.assertEqual(list(result["forecast_bc"].columns), list(FORECAST_COLUMNS))
        self.assertIn("NO_DATA", {w["code"] for w in result["warnings"]})
        self.assertFalse(result["metadata"]["complete"])

    def test_reader_errors_are_preserved(self):
        self.reader["errors"] = [{"code": "SOURCE_ERROR"}]
        result = self.generate()
        self.assertIn("SOURCE_ERROR", {e["code"] for e in result["errors"]})
        self.assertEqual(result["metadata"]["generated_rows"], 0)


class RealForecastTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = Path(os.environ.get("MRR_REAL_FILE", Path(__file__).resolve().parents[1] / "MRR" / "Opencell_MRR.xlsx"))
        if not cls.path.exists():
            raise unittest.SkipTest("Classeur réel absent")
        cls.before_hash = sha256(cls.path.read_bytes()).hexdigest()
        cls.reader = load_mrr(cls.path)

    def test_real_mrr_without_referential(self):
        from opencell.billing.forecast_generator import generate_forecast
        ht = generate_forecast(self.reader)
        self.assertEqual(ht["errors"], [])
        self.assertTrue(ht["metadata"]["complete"])
        self.assertEqual(ht["metadata"]["closing_month"], "2026-08-01")
        self.assertGreater(ht["metadata"]["generated_rows"], 1000)
        for code in ("bc", "mc", "wc"):
            self.assertTrue((pd.Series(ht["forecast_" + code]["Period start date"]) > pd.Timestamp("2026-08-31").date()).all())
        strict = generate_forecast(self.reader, allow_incomplete=False)
        self.assertFalse(strict["metadata"]["complete"])
        self.assertEqual(sha256(self.path.read_bytes()).hexdigest(), self.before_hash)


class ExcelExportTests(unittest.TestCase):
    def setUp(self):
        ForecastTests.setUp(self)
        self.forecast = ForecastTests.generate(self)
        self.target = self.directory / "nested" / "billing" / "Forecast_Opencell.xlsx"

    def export(self, **kwargs):
        from opencell.export.excel import export_forecast
        return export_forecast(self.forecast, self.target, **kwargs)

    def test_generation_reopen_structure_values_and_formats(self):
        from opencell.export.excel import EXPORT_COLUMNS, DATE_FORMAT, MONEY_FORMAT
        result = self.export()
        self.assertEqual(result["errors"], [])
        self.assertTrue(result["metadata"]["verified"])
        wb = openpyxl.load_workbook(self.target)
        try:
            self.assertEqual(wb.sheetnames, ["ForecastBC", "ForecastMC", "ForecastWC"])
            for sheet in wb:
                self.assertEqual(sheet.max_row, 4)
                self.assertEqual(tuple(c.value for c in sheet[1]), EXPORT_COLUMNS)
                self.assertEqual(sheet.freeze_panes, "A2")
                self.assertEqual(sheet.auto_filter.ref, "A1:AD4")
                self.assertTrue(sheet["A1"].font.bold)
                rows = {(sheet.cell(r, 4).value, sheet.cell(r, 13).value): r for r in range(2, 5)}
                r = rows[("SUAAA-FR-A", datetime(2026, 1, 1))]
                self.assertEqual(sheet.cell(r, 1).value, "Client A")
                self.assertEqual(sheet.cell(r, 2).value, "Client A SA")
                self.assertEqual(sheet.cell(r, 3).value, "SUAAA")
                self.assertEqual(sheet.cell(r, 5).value, "Projet A")
                self.assertEqual(sheet.cell(r, 8).value, 0.2)
                self.assertEqual(sheet.cell(r, 8).number_format, "0%")
                self.assertEqual(sheet.cell(r, 7).value, sheet.cell(r, 13).value)  # Invoice ID = Invoice date
                self.assertEqual(sheet.cell(r, 7).number_format, DATE_FORMAT)
                self.assertEqual(sheet.cell(r, 9).value, "NA")
                self.assertEqual(sheet.cell(r, 12).value, "Advanced Support")
                self.assertEqual(sheet.cell(r, 16).value, datetime(2026, 1, 31))
                self.assertEqual(sheet.cell(r, 19).value, "Unpaid")
                self.assertEqual(sheet.cell(r, 21).value, datetime(2026, 1, 31))  # + 30 jours
                self.assertEqual(sheet.cell(r, 22).value, "FALSE")
                self.assertEqual(sheet.cell(r, 24).value, "EUR")
                self.assertEqual(sheet.cell(r, 25).value, 100)
                self.assertEqual(sheet.cell(r, 25).number_format, MONEY_FORMAT)
                self.assertEqual(sheet.cell(r, 26).value, 120)
                self.assertEqual(sheet.cell(r, 27).value, 20)
                self.assertEqual(sheet.cell(r, 28).value, "Backlog")
                self.assertEqual(sheet.cell(r, 29).value, "Carry-over")
        finally:
            wb.close()

    def test_reference_columns_are_read_and_checked(self):
        reference = self.directory / "bad-reference.xlsx"
        wb = openpyxl.Workbook()
        wb.active.title = "Forecast BC"
        wb.active.append(["wrong"])
        wb.save(reference)
        wb.close()
        self.assertTrue(self.export(reference_path=reference)["errors"])
        self.assertFalse(self.target.exists())

    def test_empty_complete_exports_headers(self):
        self.reader["data"]["amount"] = 0
        self.forecast = ForecastTests.generate(self)
        self.assertTrue(self.forecast["metadata"]["complete"])
        result = self.export()
        self.assertEqual(result["errors"], [])
        self.assertIn("EMPTY_FORECAST", {w["code"] for w in result["warnings"]})
        wb = openpyxl.load_workbook(self.target)
        try:
            self.assertEqual([sheet.max_row for sheet in wb], [1, 1, 1])
        finally:
            wb.close()

    def test_incomplete_never_creates_final(self):
        self.forecast = ForecastTests.generate(self, referential=None, allow_incomplete=False)
        result = self.export()
        self.assertIn("INCOMPLETE_FORECAST", {e["code"] for e in result["errors"]})
        self.assertFalse(self.target.exists())

    def test_missing_columns_and_scenario(self):
        from copy import deepcopy
        before = deepcopy(self.forecast)
        self.forecast["forecast_bc"] = self.forecast["forecast_bc"].drop(columns="Base Amount Ex VAT")
        self.assertTrue(self.export()["errors"])
        self.forecast = before
        self.forecast["forecast_bc"].loc[0, "scenario"] = "MC"
        self.assertTrue(self.export()["errors"])
        self.assertFalse(self.target.exists())

    def test_invalid_amounts_dates_and_traces(self):
        from copy import deepcopy
        from datetime import date
        from decimal import Decimal
        before = deepcopy(self.forecast)
        for field, value in (("Amount VAT", Decimal("1")), ("Amount Inc VAT", Decimal("500")),
                             ("Base Amount Ex VAT", Decimal("100.001")), ("Invoice date", date(2026, 1, 2)),
                             ("Period end date", date(2025, 1, 1)), ("decision_id", "inconnue"),
                             ("source_refs", ()), ("End customer", " ")):
            with self.subTest(field=field):
                self.forecast = deepcopy(before)
                self.forecast["forecast_bc"].at[0, field] = value
                self.assertTrue(self.export()["errors"])
                self.assertFalse(self.target.exists())

    def test_negative_parts_are_exported(self):
        mask = ForecastTests.licensing(self, "2026-02-01")
        data = self.reader["data"]
        data.loc[mask, "amount"] = data.loc[mask, "source_block"].map({"Opening": 100, "Downsell": -50, "Closing": 50}).fillna(0).values
        self.forecast = ForecastTests.generate(self)
        result = self.export()
        self.assertEqual(result["errors"], [])
        wb = openpyxl.load_workbook(self.target)
        try:
            amounts = [wb["ForecastBC"].cell(r, 25).value for r in range(2, wb["ForecastBC"].max_row + 1)]
            self.assertIn(-50, amounts)
        finally:
            wb.close()

    def test_reopen_failure_preserves_existing_file(self):
        from unittest.mock import patch
        self.target.parent.mkdir(parents=True)
        self.target.write_bytes(b"previous-file")
        with patch("opencell.export.excel._verify", side_effect=ValueError("Reopen failed")):
            result = self.export()
        self.assertTrue(result["errors"])
        self.assertEqual(self.target.read_bytes(), b"previous-file")
        self.assertEqual(list(self.target.parent.glob(".*.xlsx")), [])

    def test_input_unchanged_and_literal_formula_text(self):
        from copy import deepcopy
        self.reader["data"]["end_customer"] = "=1+1"
        self.forecast = ForecastTests.generate(self)
        before = deepcopy(self.forecast)
        result = self.export()
        self.assertEqual(result["errors"], [])
        wb = openpyxl.load_workbook(self.target)
        try:
            self.assertEqual(wb["ForecastBC"]["A2"].value, "=1+1")
            self.assertEqual(wb["ForecastBC"]["A2"].data_type, "s")
        finally:
            wb.close()
        pd.testing.assert_frame_equal(before["forecast_bc"], self.forecast["forecast_bc"])

    def test_corrupt_reference_returns_error(self):
        bad = self.directory / "corrupt.xlsx"
        bad.write_bytes(b"not excel")
        self.assertTrue(self.export(reference_path=bad)["errors"])
        self.assertFalse(self.target.exists())


class RealExcelExportTests(unittest.TestCase):
    def test_real_mrr_strict_export_is_blocked_without_referential(self):
        from opencell.billing.forecast_generator import generate_forecast
        from opencell.export.excel import export_forecast
        path = Path(os.environ.get("MRR_REAL_FILE", Path(__file__).resolve().parents[1] / "MRR" / "Opencell_MRR.xlsx"))
        if not path.exists():
            self.skipTest("Classeur réel absent")
        before = sha256(path.read_bytes()).hexdigest()
        forecast = generate_forecast(load_mrr(path), allow_incomplete=False)
        target = Path(os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir())) / ("real-blocked-" + uuid4().hex + ".xlsx")
        result = export_forecast(forecast, target)
        self.assertIn("INCOMPLETE_FORECAST", {e["code"] for e in result["errors"]})
        self.assertIsNone(result["path"])
        self.assertFalse(target.exists())
        self.assertEqual(sha256(path.read_bytes()).hexdigest(), before)


class RecapExportTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir())).resolve() / ("recap-" + uuid4().hex)
        self.directory.mkdir()
        self.addCleanup(shutil.rmtree, self.directory)

    def _sample(self, extra_metric=None):
        periods = {"ytd": {"label": "FY26 YTD"}, "fy26": {"label": "FY26 F"}, "fy27": {"label": "FY27 P"}}
        summary = {"available": True, "scenarios": {
            "BC": {"name": "Base case", "closing": "2026-07", "periods": periods, "metrics": {
                "Net MRR": {"ytd": 444.58, "fy26": 551.43, "fy27": 675.18},
                "Carry-over": {"ytd": 528.32, "fy26": 528.32, "fy27": 551.43},
                "Churn": {"ytd": -37.0, "fy26": -37.0, "fy27": -10.333},
                "Downsell": {"ytd": -88.63, "fy26": -91.19, "fy27": -9.80},
                "Upsell": {"ytd": 18.21, "fy26": 83.62, "fy27": 63.88},
                "New": {"ytd": 23.68, "fy26": 67.68, "fy27": 80.0},
                "Revenue": {"ytd": 4000.85, "fy26": 6394.03, "fy27": 7476.71},
                "Licensing": {"ytd": 3833.29, "fy26": 5890.46, "fy27": 6999.28},
                "Services": {"ytd": 167.56, "fy26": 503.56, "fy27": 477.44},
            }},
            "MC": {"name": "Mid case", "closing": "2026-07", "periods": periods, "metrics": {
                "Net MRR": {"ytd": 444.58, "fy26": 528.43, "fy27": 650.31},
                "Revenue": {"ytd": 3990.65, "fy26": 5969.83, "fy27": 7019.08},
            }},
        }}
        return summary

    def test_recap_frames_build_ordered_tables(self):
        from opencell.export.excel import recap_frames
        frames = recap_frames({"recap": self._sample()})
        self.assertEqual(set(frames), {"BC", "MC"})
        self.assertEqual(list(frames["BC"].columns), ["Mesure", "Mois de clôture (YTD)", "Fin 2026", "Fin 2027"])
        self.assertEqual(list(frames["BC"]["Mesure"]), ["Net MRR", "Carry-over", "Churn", "Downsell", "Upsell",
                                                        "New", "Revenue", "Licensing", "Services"])
        self.assertEqual(frames["BC"].iloc[0, 1], 444.58)
        self.assertEqual(frames["BC"].iloc[6, 1], 4000.85)

    def test_recap_frames_missing_reader_is_empty(self):
        from opencell.export.excel import recap_frames
        self.assertEqual(recap_frames(None), {})
        self.assertEqual(recap_frames({"recap": {"available": False, "scenarios": {}}}), {})

    def test_export_recap_roundtrip_all_and_single(self):
        from opencell.export.excel import export_recap
        frames = {}
        for code, section in self._sample()["scenarios"].items():
            import pandas as pd
            frame = pd.DataFrame({"Mesure": list(section["metrics"]),
                                  "Mois de clôture (YTD)": [m["ytd"] for m in section["metrics"].values()]})
            frames[code] = frame
        target = self.directory / "Recap.xlsx"
        exported = export_recap(frames, target)
        self.assertTrue(Path(exported).is_file())
        wb = openpyxl.load_workbook(target)
        try:
            self.assertEqual(wb.sheetnames, ["RecapBC", "RecapMC"])
            self.assertEqual(wb["RecapBC"]["A1"].value, "Mesure")
            self.assertEqual(wb["RecapBC"]["A2"].value, "Net MRR")
            self.assertAlmostEqual(wb["RecapBC"]["B8"].value, 4000.85, places=2)
            self.assertTrue(wb["RecapBC"]["A1"].font.bold)
        finally:
            wb.close()

    def test_export_recap_rejects_empty_and_bad_extension(self):
        from opencell.export.excel import export_recap
        with self.assertRaises(ValueError):
            export_recap({}, self.directory / "Recap.xlsx")
        with self.assertRaises(ValueError):
            export_recap(self._sample()["scenarios"], self.directory / "Recap.csv")

    def test_create_recap_download_all_and_single(self):
        from opencell.billing.workflow import create_recap_download
        variable = self._sample()
        blob, errs = create_recap_download(variable)
        self.assertEqual(errs, [])
        self.assertTrue(blob)
        wb = openpyxl.load_workbook(BytesIO(blob))
        try:
            self.assertEqual(wb.sheetnames, ["RecapBC", "RecapMC"])
        finally:
            wb.close()
        one, errs_one = create_recap_download(variable, scenarios=["BC"])
        self.assertEqual(errs_one, [])
        wb = openpyxl.load_workbook(BytesIO(one))
        try:
            self.assertEqual(wb.sheetnames, ["RecapBC"])
        finally:
            wb.close()
        absent, errs_absent = create_recap_download({"available": False, "scenarios": {}})
        self.assertIsNone(absent)
        self.assertTrue(errs_absent)


if __name__ == "__main__":
    unittest.main()
