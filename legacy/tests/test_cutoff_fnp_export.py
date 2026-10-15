import unittest
from datetime import date
from decimal import Decimal
from io import BytesIO
from pathlib import Path

import pandas as pd
from openpyxl import load_workbook

from opencell.cutoff.detection import detect
from opencell.cutoff.fnp import apply_fnp
from opencell.cutoff.fnp_import import FNP_SPEC, to_fnp_frame
from opencell.cutoff.fnp_journal import build_fnp_journal
from opencell.cutoff.fnp_validation import validate_fnp
from opencell.export.excel import FnpExportError, export_fnp


class FnpExportTests(unittest.TestCase):
    close = date(2026, 8, 31)
    path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off (2).xlsx")

    def _reference(self):
        if not self.path.exists():
            self.skipTest("Classeur de référence non présent")
        detected = detect(self.path.read_bytes(), self.path.name, FNP_SPEC)
        rows = apply_fnp(to_fnp_frame(detected), self.close)
        validation = validate_fnp(rows, self.close)
        return rows, build_fnp_journal(rows, self.close, validation)

    def test_reference_reopens_with_expected_sheets_values_and_formats(self):
        rows, journal = self._reference()
        content = export_fnp(rows, journal, sheets="both", report={"Fichier": self.path.name})
        workbook = load_workbook(BytesIO(content), data_only=False)
        try:
            self.assertEqual(workbook.sheetnames, ["FNP_Input", "FNP_Ecriture", "FNP_Import_Rapport"])
            self.assertEqual(workbook["FNP_Input"].max_row, 26)
            self.assertEqual(workbook["FNP_Ecriture"].max_row, 34)
            self.assertEqual(workbook["FNP_Input"].auto_filter.ref, "A1:M25")
            self.assertEqual(workbook["FNP_Ecriture"].auto_filter.ref, "A1:I32")
            self.assertEqual(workbook["FNP_Input"]["A26"].value, "TOTAL FACTURES NON PARVENUES")
            self.assertEqual(workbook["FNP_Input"]["E26"].value, 164635.52)
            self.assertEqual(workbook["FNP_Input"]["H26"].value, 29514.14)
            self.assertEqual(workbook["FNP_Input"]["I26"].value, 194149.66)
            self.assertEqual(workbook["FNP_Ecriture"]["F33"].value, 194149.66)
            self.assertEqual(workbook["FNP_Ecriture"]["G33"].value, 194149.66)
            self.assertEqual(workbook["FNP_Input"]["D6"].data_type, "s")
            self.assertEqual(workbook["FNP_Input"]["E25"].number_format, "#,##0.00")
            self.assertEqual(workbook["FNP_Input"]["F3"].value, 0.2)
            self.assertEqual(workbook["FNP_Input"]["F3"].number_format, "0.00%")
            self.assertEqual(workbook["FNP_Ecriture"]["A2"].value.date(), self.close)
            self.assertEqual(workbook["FNP_Ecriture"]["A2"].number_format, "dd/mm/yyyy")
            self.assertEqual(workbook["FNP_Input"]["B3"].data_type, "s")
            self.assertEqual(workbook["FNP_Input"].freeze_panes, "A2")
            self.assertEqual(workbook["FNP_Input"]["A1"].fill.fgColor.rgb[-6:], "F52401")
        finally:
            workbook.close()

    def test_formula_like_text_is_written_as_text(self):
        rows = pd.DataFrame([{
            "Description": "=CMD()", "N° compte": "62266", "Code analytique": "RDEXP",
            "Calcul HT": "=1+1", "Montant HT": Decimal("2"), "Taux TVA (%)": Decimal("20"),
            "TVA forcée": None, "TVA": Decimal("0.40"), "TTC": Decimal("2.40"), "Note": "+note",
            "Source": "Manuel", "Ligne fichier": None, "Statut": "valide",
        }])
        journal = pd.DataFrame(columns=("Date", "Code journal", "Numéro de compte", "Libellé de pièce",
                                        "Libellé de ligne", "Débit", "Crédit", "Famille de catégories", "Catégorie", "Ligne source"))
        journal.attrs.update(export_allowed=True, has_blocking=False, debit_column="Débit", credit_column="Crédit")
        content = export_fnp(rows, journal, sheets="input")
        workbook = load_workbook(BytesIO(content), data_only=False)
        try:
            self.assertEqual(workbook["FNP_Input"]["A2"].value, "=CMD()")
            self.assertEqual(workbook["FNP_Input"]["A2"].data_type, "s")
            self.assertEqual(workbook["FNP_Input"]["D2"].value, "=1+1")
            self.assertEqual(workbook["FNP_Input"]["D2"].data_type, "s")
        finally:
            workbook.close()

    def test_blocking_or_unbalanced_journal_refuses_export(self):
        rows, journal = self._reference()
        journal.attrs["has_blocking"] = True
        with self.assertRaises(FnpExportError):
            export_fnp(rows, journal, sheets="ecriture")

    def test_custom_columns_and_report_formula_text(self):
        rows, journal = self._reference()
        rows["Commentaire"] = "=CMD()"
        content = export_fnp(rows, journal, report={"=Champ": "=CMD()"})
        workbook = load_workbook(BytesIO(content))
        try:
            headers = [c.value for c in workbook["FNP_Input"][1]]
            column = headers.index("Commentaire") + 1
            self.assertEqual(workbook["FNP_Input"].cell(2, column).data_type, "s")
            self.assertNotIn("Commentaire", [c.value for c in workbook["FNP_Ecriture"][1]])
            self.assertEqual(workbook["FNP_Import_Rapport"]["B2"].data_type, "s")
            self.assertEqual(workbook["FNP_Import_Rapport"]["A2"].data_type, "s")
        finally:
            workbook.close()

    def test_empty_modes_and_unvalidated_journal(self):
        from opencell.cutoff.schema import empty_fnp_frame
        rows = apply_fnp(empty_fnp_frame(), self.close)
        journal = build_fnp_journal(rows, self.close, validate_fnp(rows, self.close))
        for mode, names in (("input", ["FNP_Input"]), ("ecriture", ["FNP_Ecriture"]),
                            ("both", ["FNP_Input", "FNP_Ecriture"])):
            workbook = load_workbook(BytesIO(export_fnp(rows, journal, sheets=mode)))
            self.assertEqual(workbook.sheetnames, names)
            workbook.close()
        journal.attrs.clear()
        with self.assertRaises(FnpExportError):
            export_fnp(rows, journal)
        journal.attrs["export_allowed"] = True
        journal.attrs["has_blocking"] = False
        journal.loc[0, "Débit"] = Decimal("1")
        with self.assertRaises(FnpExportError):
            export_fnp(rows, journal, sheets="ecriture")


if __name__ == "__main__":
    unittest.main()
