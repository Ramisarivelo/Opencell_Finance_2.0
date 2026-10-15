"""Contrôles de l'export Excel PCA (tâche 10)."""
import unittest
from datetime import date, datetime
from decimal import Decimal
from io import BytesIO
from pathlib import Path

import openpyxl
import pandas as pd

from opencell.cutoff.pca import apply_pca
from opencell.cutoff.pca_journal import build_pca_journal
from opencell.cutoff.pca_validation import validate_pca
from opencell.export.excel import PcaExportError, export_pca


FIXTURE = Path(__file__).parent / "cutoff" / "fixtures" / "pca_aout_2026.csv"
CUTOFF = date(2026, 8, 31)


def reference_data():
    rows = pd.read_csv(FIXTURE, sep=";", encoding="utf-8-sig")
    frame = apply_pca(rows, CUTOFF)
    validation = validate_pca(frame, CUTOFF)
    return frame, build_pca_journal(frame, CUTOFF, validation)


class PcaExcelExportTests(unittest.TestCase):
    def test_reference_workbook_shape_totals_and_reopen(self):
        frame, journal = reference_data()
        content = export_pca(frame, journal, sheets="both", report={"sheet": "PCA", "header": 5})
        workbook = openpyxl.load_workbook(BytesIO(content), data_only=False)
        self.assertEqual(workbook.sheetnames, ["PCA_Input", "PCA_Ecriture", "PCA_Import_Rapport"])
        self.assertEqual(workbook["PCA_Input"].max_row, 29)  # header + 27 + total
        self.assertEqual(workbook["PCA_Ecriture"].max_row, 53)  # header + 50 + 2 controls
        self.assertEqual(workbook["PCA_Input"]["C29"].value, 2909659.0)
        self.assertEqual(workbook["PCA_Input"]["I29"].value, 1942939.95)
        self.assertEqual(workbook["PCA_Input"]["J29"].value, 966719.05)
        self.assertIsInstance(workbook["PCA_Input"]["E2"].value, datetime)
        self.assertEqual(workbook["PCA_Input"]["H2"].number_format, "0.00%")
        sheet = workbook["PCA_Ecriture"]
        self.assertAlmostEqual(sheet["F52"].value, 966719.05, places=2)
        self.assertAlmostEqual(sheet["G52"].value, 966719.05, places=2)
        self.assertEqual(sheet.freeze_panes, "A2")
        self.assertTrue(sheet.auto_filter.ref.startswith("A1:"))
        self.assertEqual(sheet["A2"].number_format, "yyyy\\-mm\\-dd;@")
        workbook.close()

    def test_actual_excel_reference_and_file_output(self):
        from opencell.cutoff.detection import detect
        from opencell.cutoff.pca_import import PCA_SPEC, to_pca_frame
        path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx")
        if not path.exists():
            self.skipTest("Classeur de référence absent")
        detection = detect(path.read_bytes(), path.name, PCA_SPEC)
        frame = apply_pca(to_pca_frame(detection), CUTOFF)
        journal = build_pca_journal(frame, CUTOFF, validate_pca(frame, CUTOFF))
        target = Path("tmp-test") / "pca-export-reference.xlsx"
        try:
            export_pca(frame, journal, target, report=detection)
            with target.open("rb") as stream:
                workbook = openpyxl.load_workbook(stream)
                self.assertEqual(workbook["PCA_Input"].max_row, 29)
                self.assertEqual(workbook["PCA_Ecriture"].max_row, 53)
                self.assertEqual(workbook["PCA_Ecriture"]["F52"].value, 966719.05)
                workbook.close()
        finally:
            target.unlink(missing_ok=True)

    def test_custom_column_stays_input_only(self):
        frame, journal = reference_data()
        frame["Commentaire"] = "à vérifier"
        content = export_pca(frame, journal, sheets="both")
        workbook = openpyxl.load_workbook(BytesIO(content), data_only=False)
        self.assertIn("Commentaire", [cell.value for cell in workbook["PCA_Input"][1]])
        self.assertNotIn("Commentaire", [cell.value for cell in workbook["PCA_Ecriture"][1]])
        workbook.close()

    def test_formula_like_source_is_text(self):
        frame, journal = reference_data()
        frame.loc[0, "Client"] = "=HYPERLINK(\"http://bad\")"
        content = export_pca(frame, journal, sheets="input")
        workbook = openpyxl.load_workbook(BytesIO(content), data_only=False)
        cell = workbook["PCA_Input"]["A2"]
        self.assertNotEqual(cell.data_type, "f")
        self.assertEqual(cell.value, '=HYPERLINK("http://bad")')
        workbook.close()

    def test_blocking_or_unbalanced_journal_is_refused(self):
        frame, journal = reference_data()
        broken = journal.copy()
        broken.attrs.update(journal.attrs)
        broken.attrs["export_allowed"] = False
        with self.assertRaises(PcaExportError):
            export_pca(frame, broken)
        unbalanced = journal.copy()
        unbalanced.attrs.update(journal.attrs)
        unbalanced.loc[0, "Débit"] = Decimal("1.00")
        with self.assertRaises(PcaExportError):
            export_pca(frame, unbalanced)


if __name__ == "__main__":
    unittest.main()
