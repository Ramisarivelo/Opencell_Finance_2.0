"""Recette bout en bout AAE (tâche 11 du guide)."""
import unittest
from io import BytesIO
from pathlib import Path
from decimal import Decimal

import openpyxl
import pandas as pd

from opencell.cutoff.aae import apply_aae, compute_totals
from opencell.cutoff.aae_import import AAE_SPEC, reconcile, to_aae_frame
from opencell.cutoff.aae_journal import build_aae_journal, check_balance
from opencell.cutoff.aae_validation import validate_aae
from opencell.cutoff.detection import detect
from opencell.cutoff.referentiel import load_vat_referential
from opencell.export.excel import export_aae, AaeExportError


ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests/cutoff/fixtures/aae_aout_2026.csv"


class AaeEndToEndTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.reference = load_vat_referential({
            "DEMOCLIENTAZ": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAA": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAC": {"soumis_tva": "non", "taux": "0"},
            "DEMOCLIENTAL": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAF": {"soumis_tva": "oui", "taux": "20%"},
        })

    def test_csv_detection_to_export_roundtrip(self):
        detected = detect(FIXTURE.read_bytes(), FIXTURE.name, AAE_SPEC)
        self.assertEqual((detected.type_detecte, detected.status, len(detected.rows)), ("aae", "pret", 5))
        imported = to_aae_frame(detected)
        self.assertEqual(imported["Ligne fichier"].tolist(), [2, 3, 4, 5, 6])
        report = reconcile(imported, detected, self.reference)
        self.assertTrue(report["coherent"])
        computed = apply_aae(imported, self.reference)
        totals = compute_totals(computed)
        self.assertEqual((totals["total_ht"], totals["total_tva"], totals["total_ttc"]),
                         (Decimal("22167.94"), Decimal("3766.92"), Decimal("25934.86")))
        validation = validate_aae(computed, "31/08/2026", self.reference)
        self.assertFalse(validation.has_blocking)
        self.assertEqual(len(validation.warnings), 2)
        journal = build_aae_journal(computed, "31/08/2026", validation)
        self.assertEqual(len(journal), 14)
        self.assertTrue(check_balance(journal)["equilibre"])
        workbook = openpyxl.load_workbook(BytesIO(export_aae(computed, journal, report=report)))
        try:
            self.assertEqual(workbook.sheetnames, ["AAE_Input", "AAE_Ecriture", "AAE_Import_Rapport"])
            self.assertEqual(workbook["AAE_Input"].max_row, 7)
            self.assertEqual(workbook["AAE_Ecriture"].max_row, 17)
            self.assertEqual(workbook["AAE_Ecriture"]["F16"].value, 25934.86)
            self.assertEqual(workbook["AAE_Ecriture"]["G16"].value, 25934.86)
        finally:
            workbook.close()

    def test_closing_month_changes_date_and_piece(self):
        raw = pd.read_csv(FIXTURE, sep=";", encoding="utf-8-sig")
        computed = apply_aae(raw, self.reference)
        validation = validate_aae(computed, "30/09/2026", self.reference)
        journal = build_aae_journal(computed, "30/09/2026", validation)
        self.assertEqual(journal["Date"].iloc[0].isoformat(), "2026-09-30")
        self.assertEqual(set(journal["Libellé de pièce"]), {"AAE 9"})
        self.assertTrue(check_balance(journal)["equilibre"])

    def test_zero_amount_is_valid_warning_but_generates_no_entry(self):
        raw = pd.read_csv(FIXTURE, sep=";", encoding="utf-8-sig")
        raw.loc[0, "Montant HT"] = "0"
        computed = apply_aae(raw, self.reference)
        validation = validate_aae(computed, "31/08/2026", self.reference)
        journal = build_aae_journal(computed, "31/08/2026", validation)
        self.assertIn("A3_AMOUNT_ZERO", {p["code"] for p in validation.warnings})
        self.assertEqual(len(journal), 11)
        self.assertTrue(check_balance(journal)["equilibre"])

    def test_negative_amount_blocks_and_prevents_export(self):
        raw = pd.read_csv(FIXTURE, sep=";", encoding="utf-8-sig")
        raw.loc[0, "Montant HT"] = "-1"
        computed = apply_aae(raw, self.reference)
        validation = validate_aae(computed, "31/08/2026", self.reference)
        journal = build_aae_journal(computed, "31/08/2026", validation)
        self.assertTrue(validation.has_blocking)
        with self.assertRaises(AaeExportError):
            export_aae(computed, journal)

    def test_streamlit_selector_reaches_aae_page(self):
        """Vérifie le sélecteur Cut-off -> AAE avec l'outil AppTest disponible."""
        from streamlit.testing.v1 import AppTest
        script = ROOT / f".aae-app-test-{self.id().split('.')[-1]}.py"
        script.write_text(
            "import streamlit as st\n"
            "st.session_state['closing_month'] = '2026-08'\n"
            "st.session_state['cutoff_active_action'] = 'AAE'\n"
            "import opencell.ui.pages.cut_off\n",
            encoding="utf-8",
        )
        try:
            app = AppTest.from_file(str(script))
            app.run(timeout=30)
            self.assertFalse(app.exception)
            self.assertTrue(any("AAE" in str(item.value) for item in list(app.header) + list(app.subheader)))
            self.assertTrue(any("AAE" in str(item.value) for item in app.markdown))
        finally:
            if script.exists():
                script.unlink()


if __name__ == "__main__":
    unittest.main()
