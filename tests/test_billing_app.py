"""Streamlit AppTest exercises real uploads, generation and downloadable XLSX."""
from pathlib import Path
from io import BytesIO
import os
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

import openpyxl
from datetime import datetime


def _inherited_temp(suffix=None, prefix=None, dir=None):
    path = Path(dir or os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir())) / ((prefix or "tmp") + uuid4().hex + (suffix or ""))
    path.mkdir()
    return str(path)

with patch("tempfile.mkdtemp", side_effect=_inherited_temp):
    from streamlit.testing.v1 import AppTest

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import test_billing as fixtures
from referential_fixture import referential_bytes

ROOT = Path(__file__).resolve().parents[1]


class StreamlitTests(unittest.TestCase):
    def setUp(self):
        # Windows Python 3.13 mode 0o700 temp directories conflict with this
        # sandbox's ACLs. Test directories use normal inherited permissions.
        def temporary(suffix=None, prefix=None, dir=None):
            root = Path(dir or os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir()))
            path = root / ((prefix or "tmp") + uuid4().hex + (suffix or ""))
            path.mkdir()
            return str(path)
        self.patch = patch("tempfile.mkdtemp", side_effect=temporary)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        # Aucun référentiel réel du poste ne doit être chargé implicitement.
        environment = patch.dict(os.environ, {"OPENCELL_REFERENTIEL": str(Path(__file__).resolve().parent / "absent.xlsx")})
        environment.start()
        self.addCleanup(environment.stop)
        fixtures.ForecastTests.setUp(self)
        self.content = (self.directory / "mrr.xlsx").read_bytes()
        forbidden = ("prediction.", "sksurv", "lifelines")
        self.prediction_modules_before = {name for name in sys.modules if name.startswith(forbidden)}
        self.app = AppTest.from_file(str(ROOT / "app.py"), default_timeout=60).run()
        self.assertFalse(self.app.exception)

    def upload(self):
        self.app.file_uploader(key="mrr_upload").set_value(("fixture.xlsx", self.content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).run()
        self.assertFalse(self.app.exception)

    def upload_referential(self, **kwargs):
        self.app.file_uploader(key="referentiel_upload").set_value(
            ("referentiel.xlsx", referential_bytes(**kwargs), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).run()
        self.assertFalse(self.app.exception)

    def licence_row(self, blob, month="2026-01-01"):
        """Valeurs de la ligne licence Client A du mois, par en-tête, dans ForecastBC."""
        wb = openpyxl.load_workbook(BytesIO(blob))
        try:
            sheet = wb["ForecastBC"]
            header = [c.value for c in sheet[1]]
            for row in sheet.iter_rows(min_row=2, values_only=True):
                values = dict(zip(header, row))
                if values["Long code"] == "SUAAA-FR-A" and values["Invoice date"] == datetime.fromisoformat(month):
                    return values
            raise AssertionError("ligne licence introuvable")
        finally:
            wb.close()

    def test_start_and_placeholder_without_prediction_import(self):
        self.assertTrue(any(t.value == "Base de facturation" for t in self.app.title))
        self.app.switch_page("opencell/ui/pages/payment_prediction.py").run()
        self.assertFalse(self.app.exception)
        self.assertTrue(any(t.value == "Prédiction du délai de règlement" for t in self.app.title))
        self.assertTrue(any(s.value == "Module en préparation" for s in self.app.subheader))
        self.assertFalse(self.app.file_uploader)
        self.app.button(key="back_to_billing").click().run()
        self.assertTrue(any(t.value == "Base de facturation" for t in self.app.title))
        after = {name for name in sys.modules if name.startswith(("prediction.", "sksurv", "lifelines"))}
        self.assertEqual(after, self.prediction_modules_before)

    def upload_v6(self, name):
        import v6_fixture
        path = v6_fixture.build(self.directory / name)
        self.app.file_uploader(key="mrr_upload").set_value(
            (name, path.read_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).run()
        self.assertFalse(self.app.exception)

    def test_v6_upload_reads_closing_from_file_name_and_generates(self):
        self.upload_v6("20260831_Opencell_MRR_v6.xlsx")
        self.assertIn("Structure valide", [s.value for s in self.app.success])
        self.assertEqual(self.app.selectbox(key="closing_month").value, "2026-08")
        self.assertFalse(self.app.button(key="generate").disabled)
        self.upload_referential()
        self.app.button(key="generate").click().run()
        self.assertFalse(self.app.exception)
        forecast = self.app.session_state["forecast"]
        self.assertEqual((forecast["metadata"]["format"], forecast["metadata"]["closing_month"]), ("v6", "2026-08-01"))
        self.assertGreater(forecast["metadata"]["generated_rows"], 0)
        self.assertTrue(self.app.session_state["excel_bytes"])

    def test_v6_without_date_in_name_requires_closing(self):
        self.upload_v6("Opencell_MRR_v6.xlsx")
        self.assertEqual(self.app.selectbox(key="closing_month").value, "")
        self.assertTrue(self.app.button(key="generate").disabled)
        self.app.selectbox(key="closing_month").set_value("2026-08").run()
        self.assertFalse(self.app.button(key="generate").disabled)

    def test_monthly_mrr_table_uses_license_and_services_labels(self):
        self.upload()
        natures = set()
        for frame in self.app.dataframe:
            value = frame.value
            if value is not None and "Nature" in value.columns:
                natures |= set(value["Nature"])
        self.assertEqual(natures, {"License", "Services"})

    def test_every_registered_module_has_a_page_that_renders(self):
        from opencell.ui.modules import MODULES
        for module in MODULES:
            with self.subTest(module=module.key):
                self.assertTrue((ROOT / module.page_path).is_file())
                self.app.switch_page(module.page_path).run()
                self.assertFalse(self.app.exception)
                self.assertTrue(any(t.value == module.title for t in self.app.title))
                if not module.live:
                    self.assertTrue(any(s.value == "Module en préparation" for s in self.app.subheader))

    def test_loaded_file_and_settings_survive_module_switch(self):
        self.upload()
        self.upload_referential()
        self.app.selectbox(key="closing_month").set_value("2026-01").run()
        self.app.button(key="generate").click().run()
        self.app.switch_page("opencell/ui/pages/cut_off.py").run()
        self.assertFalse(self.app.exception)
        self.assertTrue(any("est générée" in c.value for c in self.app.caption))
        self.app.button(key="back_to_billing").click().run()
        self.assertFalse(self.app.exception)
        self.assertIn("Structure valide", [s.value for s in self.app.success])
        self.assertEqual(self.app.selectbox(key="closing_month").value, "2026-01")
        self.assertIn("forecast", self.app.session_state)
        self.assertEqual(self.app.session_state["referential"].source_name, "referentiel.xlsx")

    def test_cutoff_selector_switches_pca_fae_and_preserves_state(self):
        self.app.session_state["closing_month"] = "2026-08"
        self.app.switch_page("opencell/ui/pages/cut_off.py").run()
        self.assertFalse(self.app.exception)
        self.assertEqual(self.app.session_state["cutoff_active_action"], "PCA")
        self.app.button(key="cutoff_action_PCA").click().run()
        self.assertTrue(any("PCA" in s.value for s in self.app.subheader))
        self.app.button(key="cutoff_action_FAE").click().run()
        self.app.radio(key="fae_work_mode").set_value("Consulter la clôture sélectionnée").run()
        self.assertEqual(self.app.session_state["cutoff_active_action"], "FAE")
        self.assertTrue(self.app.file_uploader(key="cutoff_fae_upload"))
        self.assertIn("cutoff_fae_rows", self.app.session_state)

    def test_cutoff_draft_can_be_saved_from_streamlit(self):
        from opencell.cutoff.schema import empty_fae_frame
        draft_dir = self.directory / "cutoff-drafts"
        environment = patch.dict(os.environ, {"OPENCELL_CUTOFF_DRAFT_DIR": str(draft_dir)})
        environment.start()
        self.addCleanup(environment.stop)
        self.app.session_state["closing_month"] = "2026-08"
        self.app.session_state["cutoff_fae_rows"] = empty_fae_frame()
        self.app.switch_page("opencell/ui/pages/cut_off.py").run()
        self.app.button(key="cutoff_action_FAE").click().run()
        self.app.radio(key="fae_work_mode").set_value("Consulter la clôture sélectionnée").run()
        self.assertFalse(self.app.exception)
        self.app.button(key="cutoff_save_draft").click().run()
        self.assertTrue((draft_dir / "FAE" / "2026-08.json").is_file())


    def test_cutoff_without_mrr_can_select_own_closing(self):
        self.app.switch_page("opencell/ui/pages/cut_off.py").run()
        self.assertFalse(self.app.exception)
        self.assertEqual(self.app.selectbox(key="cutoff_closing_month").value, "")
        self.app.selectbox(key="cutoff_closing_month").set_value("2026-08").run()
        self.app.button(key="cutoff_action_FAE").click().run()
        self.app.radio(key="fae_work_mode").set_value("Consulter la clôture sélectionnée").run()
        self.assertFalse(self.app.exception)
        self.assertTrue(self.app.file_uploader(key="cutoff_fae_upload"))
        self.assertEqual(str(self.app.session_state["cutoff_fae_closing_date"]), "2026-08-31")
        self.app.selectbox(key="cutoff_closing_month").set_value("2026-09").run()
        self.assertFalse(self.app.exception)
        self.assertEqual(str(self.app.session_state["cutoff_fae_closing_date"]), "2026-09-30")
        self.app.button(key="cutoff_action_PCA").click().run()
        self.assertTrue(any("PCA" in s.value for s in self.app.subheader))


    def test_cutoff_fae_upload_populates_grid_and_preview(self):
        fixture = ROOT / "tests" / "cutoff" / "fixtures" / "fae_aout_2026.csv"
        self.app.session_state["closing_month"] = "2026-08"
        self.app.switch_page("opencell/ui/pages/cut_off.py").run()
        self.app.button(key="cutoff_action_FAE").click().run()
        self.app.radio(key="fae_work_mode").set_value("Consulter la clôture sélectionnée").run()
        self.app.file_uploader(key="cutoff_fae_upload").set_value(
            (fixture.name, fixture.read_bytes(), "text/csv")).run()
        self.assertFalse(self.app.exception)
        self.assertEqual(len(self.app.session_state["cutoff_fae_rows"]), 18)
        self.assertFalse(self.app.session_state["cutoff_fae_validated"])
        self.app.button(key="cutoff_fae_validate").click().run()
        self.assertFalse(self.app.exception)
        self.assertTrue(any("Écriture équilibrée" in s.value for s in self.app.success))


    def test_valid_upload_generate_preview_and_download(self):
        self.upload()
        self.assertIn("Structure valide", [s.value for s in self.app.success])
        self.assertEqual(self.app.selectbox(key="closing_month").value, "2025-12")
        self.upload_referential()
        self.app.button(key="generate").click().run()
        self.assertFalse(self.app.exception)
        self.assertFalse(self.app.error)
        blob = self.app.session_state["excel_bytes"]
        self.assertTrue(blob)
        for key in ("download_forecast", "download_bc", "download_mc", "download_wc"):
            button = self.app.download_button(key=key)
            self.assertFalse(button.value is None, key)
        wb = openpyxl.load_workbook(BytesIO(blob))
        try:
            self.assertEqual(wb.sheetnames, ["ForecastBC", "ForecastMC", "ForecastWC"])
        finally:
            wb.close()
        row = self.licence_row(blob)
        self.assertEqual(row["Base Amount Ex VAT"], 100)
        self.assertEqual(row["Currency"], "EUR")
        self.assertEqual(row["Amount VAT"], 20)
        self.assertEqual(row["Billable customer"], "Client A SA")
        self.assertIsNone(row["Note"])
        self.assertEqual(row["Payment status"], "Unpaid")
        self.assertEqual(row["Bad debt status"], "FALSE")

    def test_invalid_upload_clears_previous_download(self):
        self.upload()
        self.app.button(key="generate").click().run()
        self.assertTrue(self.app.session_state["excel_bytes"])
        self.app.file_uploader(key="mrr_upload").set_value(("invalid.xlsx", b"broken", "application/octet-stream")).run()
        self.assertFalse(self.app.exception)
        self.assertTrue(self.app.error)
        self.assertNotIn("excel_bytes", self.app.session_state)

    def test_alignment_blockage_shows_action_and_download(self):
        wb = openpyxl.load_workbook(BytesIO(self.content))
        sheet = wb.worksheets[1]
        # Change the project name only in the opening block.
        sheet.cell(6, 5, "Different project")
        stream = BytesIO()
        wb.save(stream)
        wb.close()
        self.app.file_uploader(key="mrr_upload").set_value(("misaligned.xlsx", stream.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).run()
        self.assertFalse(self.app.exception)
        self.assertTrue(self.app.error)
        self.assertTrue(any("Action :" in item.value for item in self.app.markdown))
        self.assertIsNotNone(self.app.download_button(key="download_mrr_errors"))

    def test_invalid_referential_is_reported_in_section(self):
        self.upload()
        self.app.file_uploader(key="referentiel_upload").set_value(("referentiel.xlsx", b"\xff\xfe", "application/octet-stream")).run()
        self.assertFalse(self.app.exception)
        self.assertTrue(any("référentiel illisible" in str(e.value).lower() for e in self.app.error))

    def test_referential_vat_rate_and_change_invalidates_result(self):
        self.upload()
        self.assertIsNotNone(self.app.download_button(key="download_referentiel_modele"))
        for rate, expected in ((0.2, 20), (0, 0)):
            clients = [{"Client v2": "Client A", "End customer": "Client A", "Billable customer": "Client A SA",
                        "VAT rate": rate, "Délai paiement (j)": 30}]
            self.upload_referential(clients=clients)
            self.assertNotIn("forecast", self.app.session_state)
            self.app.button(key="generate").click().run()
            self.assertFalse(self.app.exception)
            self.assertFalse(self.app.error)
            self.assertEqual(self.licence_row(self.app.session_state["excel_bytes"])["Amount VAT"], expected)

    def test_closing_month_change_invalidates_and_limits_horizon(self):
        self.upload()
        self.upload_referential()
        self.app.button(key="generate").click().run()
        self.assertEqual(self.app.session_state["forecast"]["metadata"]["generated_rows"], 9)
        self.app.selectbox(key="closing_month").set_value("2026-01").run()
        self.assertNotIn("forecast", self.app.session_state)
        self.app.button(key="generate").click().run()
        self.assertEqual(self.app.session_state["forecast"]["metadata"]["closing_month"], "2026-01-01")
        self.assertEqual(self.app.session_state["forecast"]["metadata"]["generated_rows"], 3)

    def test_imported_payment_history_replaces_power_bi(self):
        self.upload()
        payload = "End customer;Invoice date;Date paid\nClient A;2025-01-01;2025-01-31\n".encode()
        self.app.file_uploader(key="payments_upload").set_value(("paiements.csv", payload, "text/csv")).run()
        self.assertFalse(self.app.exception)
        self.assertFalse(self.app.error)
        with patch("opencell.ui.billing.load_payment_snapshot", side_effect=AssertionError("Power BI appelé")):
            self.app.button(key="generate").click().run()
        self.assertFalse(self.app.exception)
        self.assertFalse(self.app.error)
        row = self.licence_row(self.app.session_state["excel_bytes"])
        self.assertEqual((row["Date payment expected"] - row["Invoice date"]).days, 30)

    def test_settings_change_invalidates_result(self):
        self.upload()
        self.app.button(key="generate").click().run()
        self.app.checkbox(key="ht_mode").uncheck().run()
        self.assertNotIn("excel_bytes", self.app.session_state)
        self.assertNotIn("forecast", self.app.session_state)

    def test_preview_filters_are_single_row_and_filter_live(self):
        self.upload()
        self.app.button(key="generate").click().run()
        self.assertFalse(self.app.exception)
        keys = ["filter_End customer", "filter_Long code", "filter_Project",
                "filter_Deal status", "filter_Sales status"]
        widgets = [self.app.multiselect(key=k) for k in keys]
        for widget in widgets:
            self.assertTrue(widget, "missing filter widget")
        customer = widgets[0]
        options = list(customer.options)
        self.assertGreater(len(options), 0, "le jeu synthétique doit exposer un client")
        chosen = options[0]
        customer.set_value([chosen]).run()
        self.assertFalse(self.app.exception)
        # Every rendered preview dataframe only contains the selected customer.
        frames = list(self.app.dataframe)
        self.assertTrue(frames)
        checked = 0
        for frame in frames:
            value = frame.value
            if value is None or "End customer" not in value.columns or not len(value):
                continue
            self.assertEqual(set(value["End customer"].astype(str).unique()), {chosen})
            checked += 1
        self.assertGreater(checked, 0, "no filtered preview dataframe found")
        labels = [m.label for m in self.app.metric]
        self.assertIn("Lignes après filtres", labels)
        # Filtered XLSX matches the full-export structure (30 columns, 3 sheets).
        button = self.app.download_button(key="download_filtered")
        self.assertFalse(button.disabled)
        from opencell.billing.workflow import create_filtered_download
        from opencell.export.excel import preview_frames, EXPORT_COLUMNS
        forecast = self.app.session_state["forecast"]
        preview = preview_frames(forecast)
        filtered = {k: v[v["End customer"].astype(str) == chosen] for k, v in preview.items()}
        blob, errs = create_filtered_download(filtered)
        self.assertEqual(errs, [])
        self.assertTrue(blob)
        wb = openpyxl.load_workbook(BytesIO(blob))
        try:
            self.assertEqual(wb.sheetnames, ["ForecastBC", "ForecastMC", "ForecastWC"])
            for name in wb.sheetnames:
                sheet = wb[name]
                headers = tuple(c.value for c in sheet[1])
                self.assertEqual(headers, EXPORT_COLUMNS, name)
                self.assertEqual(sheet.freeze_panes, "A2")
                customers = {str(sheet.cell(r, 1).value) for r in range(2, sheet.max_row + 1)}
                if customers - {None, "None"}:
                    self.assertEqual(customers, {chosen}, name)
        finally:
            wb.close()

    def test_real_example_loads_and_downloads_in_ht_mode(self):
        self.upload()
        self.app.button(key="generate").click().run()
        self.assertFalse(self.app.exception)
        self.assertFalse(self.app.error)
        forecast = self.app.session_state["forecast"]
        self.assertGreater(forecast["metadata"]["generated_rows"], 0)
        self.assertTrue(forecast["metadata"]["complete"])
        self.assertTrue(self.app.session_state["excel_bytes"])

    def test_removed_example_is_not_available(self):
        self.assertNotIn("Utiliser le MRR d’exemple", self.app.radio(key="source_mode").options)



if __name__ == "__main__":
    unittest.main()
