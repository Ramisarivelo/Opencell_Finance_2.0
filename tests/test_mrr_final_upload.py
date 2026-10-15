"""Régression sur le classeur fourni : import, interface et export sans accès réseau."""
from pathlib import Path
from io import BytesIO
from hashlib import sha256
import os
import unittest
from unittest.mock import patch
import openpyxl
from streamlit.testing.v1 import AppTest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path(os.environ.get("OPENCELL_MRR_V3", r"C:\Users\User1\Downloads\20261005_Opencell_MRR_v3.xlsx"))

@unittest.skipUnless(SOURCE.is_file(), "Classeur MRR v3 absent")
class FinalUploadTests(unittest.TestCase):
    def test_import_generate_download_preserves_source(self):
        content = SOURCE.read_bytes()
        digest = sha256(content).hexdigest()
        snapshot = {"lookup": {}, "global_days": None, "status": "offline", "source_name": "Test sans réseau"}
        with patch.dict(os.environ, {"OPENCELL_REFERENTIEL": str(ROOT / "tests/absent.xlsx")}), patch(
            "opencell.ui.billing.load_payment_snapshot", return_value=snapshot):
            app = AppTest.from_file(str(ROOT / "app.py"), default_timeout=60).run()
            app.file_uploader(key="mrr_upload").set_value((SOURCE.name, content,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).run()
            self.assertFalse(app.exception)
            reader = app.session_state["reader"]
            self.assertEqual(reader["errors"], [])
            self.assertEqual(reader["metadata"]["scenarios"], ["BC", "MC"])
            self.assertEqual(len(reader["data"]), 22050)
            self.assertEqual(app.selectbox(key="closing_month").value, "2026-08")
            app.button(key="generate").click().run()
            self.assertFalse(app.exception)
            self.assertEqual(app.session_state["forecast"]["errors"], [])
            self.assertIn("Créer mon MRR", app.radio(key="source_mode").options)
            for key in ("download_forecast", "download_bc", "download_mc"):
                self.assertFalse(app.download_button(key=key).disabled)
            self.assertFalse(any(b.key == "download_wc" for b in app.download_button))
            book = openpyxl.load_workbook(BytesIO(app.session_state["excel_bytes"]))
            self.assertEqual(book.sheetnames, ["ForecastBC", "ForecastMC"])
            self.assertTrue(all(sheet.max_row > 1 for sheet in book))
            book.close()
        self.assertEqual(sha256(SOURCE.read_bytes()).hexdigest(), digest)
