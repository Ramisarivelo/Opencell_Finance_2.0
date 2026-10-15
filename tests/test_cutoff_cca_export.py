import unittest
from datetime import date
from decimal import Decimal
from io import BytesIO
from pathlib import Path

import pandas as pd
from openpyxl import load_workbook

from opencell.cutoff.cca import apply_cca
from opencell.cutoff.cca_import import CCA_SPEC, to_cca_frame
from opencell.cutoff.cca_journal import build_cca_journal
from opencell.cutoff.cca_validation import validate_cca
from opencell.cutoff.detection import detect
from opencell.export.excel import CcaExportError, export_cca


class CcaExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx")

    def _reference(self):
        if not self.path.exists():
            self.skipTest("Classeur de référence non présent")
        result = detect(self.path.read_bytes(), self.path.name, CCA_SPEC)
        frame = apply_cca(to_cca_frame(result), date(2026, 8, 31))
        validation = validate_cca(frame, date(2026, 8, 31))
        return frame, build_cca_journal(frame, date(2026, 8, 31), validation), validation

    def test_reference_workbook_reopens_with_expected_sheets_and_totals(self):
        rows, journal, validation = self._reference()
        content = export_cca(rows, journal, sheets="both", report={"Fichier": "reference.xlsx"})
        workbook = load_workbook(BytesIO(content), data_only=False)
        try:
            self.assertEqual(workbook.sheetnames, ["CCA_Input", "CCA_Ecriture", "CCA_Import_Rapport"])
            self.assertEqual(workbook["CCA_Input"].max_row, 27)
            self.assertEqual(workbook["CCA_Ecriture"].max_row, 47)
            self.assertEqual(workbook["CCA_Input"].auto_filter.ref, "A1:Q26")
            self.assertEqual(workbook["CCA_Ecriture"].auto_filter.ref, "A1:I45")
            self.assertIsInstance(workbook["CCA_Input"]["C2"].value, type(__import__('datetime').datetime.now()))
            self.assertEqual(workbook["CCA_Input"]["A3"].value, "FNP")
            self.assertEqual(workbook["CCA_Input"]["F2"].value, 1128.59)
            self.assertEqual(workbook["CCA_Ecriture"]["F46"].value, 45570.27)
            self.assertEqual(workbook["CCA_Ecriture"]["G46"].value, 45570.27)
        finally:
            workbook.close()

    def test_formula_like_text_is_written_as_text(self):
        rows = pd.DataFrame([{
            "Date facture": "FNP", "Fournisseur": "=CMD()", "Date début": date(2026, 1, 1),
            "Date fin": date(2026, 12, 31), "N° compte": "6168", "Montant HT": Decimal("100"),
            "Analytique": "GAXXX", "Jours période": 365, "Jours restants": 122,
            "Prorata": Decimal("0.3342"), "CCA": Decimal("33.42"), "Charge de l'exercice": Decimal("66.58"),
            "CCA forcé": None, "Note": "+texte", "Source": "Manuel", "Ligne fichier": None, "Statut": "valide",
        }])
        validation = validate_cca(rows, date(2026, 8, 31))
        journal = build_cca_journal(rows, date(2026, 8, 31), validation)
        content = export_cca(rows, journal, sheets="input")
        workbook = load_workbook(BytesIO(content), data_only=False)
        try:
            cell = workbook["CCA_Input"]["B2"]
            self.assertEqual(cell.value, "=CMD()")
            self.assertEqual(cell.data_type, "s")
        finally:
            workbook.close()

    def test_blocking_journal_refuses_ecriture_export(self):
        rows = pd.DataFrame([{
            "Date facture": "FNP", "Fournisseur": "X", "Date début": date(2026, 1, 1),
            "Date fin": date(2026, 12, 31), "N° compte": "486", "Montant HT": Decimal("100"),
            "Analytique": "GAXXX", "CCA forcé": None,
        }])
        validation = validate_cca(rows, date(2026, 8, 31))
        journal = build_cca_journal(rows, date(2026, 8, 31), validation)
        with self.assertRaises(CcaExportError):
            export_cca(rows, journal, sheets="ecriture")


if __name__ == "__main__":
    unittest.main()
