import unittest
from io import BytesIO
from pathlib import Path
from decimal import Decimal

import openpyxl
import pandas as pd

from opencell.cutoff.fae import apply_computations
from opencell.cutoff.journal import build_fae_journal
from opencell.cutoff.referentiel import load_vat_referential
from opencell.cutoff.validation import validate_fae
from opencell.export.excel import FaeExportError, export_fae

ROOT = Path(__file__).resolve().parents[1]


class FaeExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        ref = load_vat_referential(ROOT / "tests" / "cutoff" / "fixtures" / "clients_vat.csv")
        raw = pd.read_csv(ROOT / "tests" / "cutoff" / "fixtures" / "fae_aout_2026.csv", sep=";", encoding="utf-8-sig")
        cls.rows = apply_computations(raw, ref)
        cls.validation = validate_fae(cls.rows, "31/08/2026", ref)
        cls.journal = build_fae_journal(cls.rows, "31/08/2026", cls.validation)

    def test_reference_workbook_reopens_with_expected_structure_and_totals(self):
        content = export_fae(self.rows, self.journal)
        workbook = openpyxl.load_workbook(BytesIO(content), data_only=False)
        try:
            self.assertEqual(workbook.sheetnames, ["FAE_Input", "FAE_Ecriture"])
            input_sheet = workbook["FAE_Input"]
            journal_sheet = workbook["FAE_Ecriture"]
            self.assertEqual(input_sheet.max_row, 20)  # header + 18 lignes + total
            self.assertEqual(journal_sheet.max_row, 57)  # header + 54 lignes + total + contrôle
            self.assertEqual(input_sheet["A1"].fill.fgColor.rgb, "00F52401")
            self.assertEqual(input_sheet["A1"].font.color.rgb, "00FFFFFF")
            self.assertEqual(input_sheet["C20"].value, 157957.0)
            self.assertEqual(input_sheet["F20"].value, 31591.4)
            self.assertEqual(input_sheet["G20"].value, 189548.4)
            self.assertEqual(journal_sheet["F56"].value, 189548.4)
            self.assertEqual(journal_sheet["G56"].value, 189548.4)
            self.assertEqual(journal_sheet["F57"].value, "Oui")
            self.assertEqual(journal_sheet["G57"].value, 0.0)
            self.assertEqual(journal_sheet["A2"].fill.fgColor.rgb, "00FFF2CC")
            self.assertEqual(journal_sheet["A20"].fill.fgColor.rgb, "00E7E6E6")
            self.assertTrue(journal_sheet["E2"].alignment.wrap_text)
            self.assertGreaterEqual(journal_sheet.column_dimensions["E"].width, 70)
            self.assertEqual(input_sheet.freeze_panes, "A2")
            self.assertTrue(input_sheet.auto_filter.ref)
        finally:
            workbook.close()

    def test_custom_column_is_input_only(self):
        rows = self.rows.assign(Commentaire=["note"] * len(self.rows))
        content = export_fae(rows, self.journal, sheets="both")
        workbook = openpyxl.load_workbook(BytesIO(content), data_only=False)
        try:
            self.assertIn("Commentaire", [cell.value for cell in workbook["FAE_Input"][1]])
            self.assertNotIn("Commentaire", [cell.value for cell in workbook["FAE_Ecriture"][1]])
        finally:
            workbook.close()

    def test_blocking_validation_refuses_every_export(self):
        invalid = self.rows.copy()
        invalid["Montant HT"] = invalid["Montant HT"].astype(object)
        invalid.loc[0, "Montant HT"] = "abc"
        validation = validate_fae(invalid, "31/08/2026", load_vat_referential(ROOT / "tests" / "cutoff" / "fixtures" / "clients_vat.csv"))
        journal = build_fae_journal(invalid, "31/08/2026", validation)
        with self.assertRaises(FaeExportError):
            export_fae(invalid, journal, sheets="input")

    def test_unbalanced_journal_refuses_accounting_export(self):
        broken = self.journal.copy()
        broken.loc[0, "Crédit"] = Decimal("1.00")
        with self.assertRaises(FaeExportError):
            export_fae(self.rows, broken, sheets="ecriture")


if __name__ == "__main__":
    unittest.main()
