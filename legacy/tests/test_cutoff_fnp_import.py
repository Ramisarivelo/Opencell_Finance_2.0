import io
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

from openpyxl import Workbook

from opencell.cutoff.detection import detect
from opencell.cutoff.fnp_import import FNP_SPEC, FnpImportError, reconcile, to_fnp_frame


class FnpImportTests(unittest.TestCase):
    def test_reference_workbook_detection_and_reconcile(self):
        path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off (2).xlsx")
        if not path.exists():
            self.skipTest("classeur de référence local absent")
        detection = detect(path.read_bytes(), path.name, FNP_SPEC)
        self.assertEqual((detection.status, detection.type_detecte, detection.header_row), ("pret", "fnp", 4))
        self.assertEqual(len(detection.rows), 24)
        self.assertEqual(detection.total_row, 31)
        frame = to_fnp_frame(detection)
        self.assertEqual(len(frame), 24)
        self.assertEqual(frame.iloc[1]["Calcul HT"], "15000/12*8")
        self.assertEqual(frame.iloc[10]["TVA forcée"], 0)
        report = reconcile(frame, detection, date(2026, 8, 31))
        self.assertTrue(report["coherent"])
        self.assertEqual(report["ecarts"]["montant_ht"], Decimal("0.01"))

    def test_csv_mapping_rates_and_incompatible_type(self):
        csv = ("Description;N° compte;Code analytique;Montant HT;TVA %;Commentaire;TVA;TTC\n"
               "FOURNISSEUR A;62266;GAXXX;1 000,00;20 %;note;200,00;1 200,00\n").encode("utf-8-sig")
        detection = detect(csv, "fnp.csv", FNP_SPEC)
        self.assertEqual(detection.status, "pret")
        frame = to_fnp_frame(detection)
        self.assertEqual(frame.iloc[0]["Taux TVA (%)"], 20)
        self.assertEqual(frame.iloc[0]["Montant HT"], 1000)
        self.assertEqual(frame.iloc[0]["Note"], "note")
        bad = detect(csv.replace(b"Description", b"Client"), "fnp.csv", FNP_SPEC)
        self.assertIn(bad.status, {"mapping_incomplet", "a_confirmer"})
        with self.assertRaises(FnpImportError):
            to_fnp_frame(bad)

    def test_formula_without_cache_and_renamed_headers(self):
        book = Workbook()
        sheet = book.active
        sheet.title = "Feuil1"
        sheet.append(["Titre"])
        sheet.append(["Description", "N° compte", "Axe analytique", "Montant HT", "TVA %", "Commentaire"])
        sheet.append(["A", "62266", "GAXXX", "=15000/12*8", "20 %", "ok"])
        content = io.BytesIO()
        book.save(content)
        detection = detect(content.getvalue(), "unknown.xlsx", FNP_SPEC)
        self.assertEqual(detection.status, "type_incertain")
        frame = to_fnp_frame(detection, options={"confirm_type": True})
        self.assertEqual(frame.iloc[0]["Calcul HT"], "15000/12*8")
        self.assertEqual(frame.iloc[0]["Montant HT"], 10000)

    def test_other_cutoff_sheet_is_rejected(self):
        content = b"Fournisseurs;Date debut;Date fin;Montant HT;CCA\nA;01/01/2026;31/12/2026;100;50\n"
        detection = detect(content, "cca.csv", FNP_SPEC)
        self.assertIn(detection.status, {"type_incompatible", "mapping_incomplet", "a_confirmer"})
        if detection.status == "type_incompatible":
            with self.assertRaises(FnpImportError):
                to_fnp_frame(detection)


if __name__ == "__main__":
    unittest.main()
