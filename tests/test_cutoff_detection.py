import unittest
from io import BytesIO
from pathlib import Path

import pandas as pd

from opencell.cutoff.detection import DetectionError, detect, read_workbook
from opencell.cutoff.pca import apply_pca
from opencell.cutoff.pca_import import PCA_SPEC, PcaImportError, reconcile, to_pca_frame


ROOT = Path(__file__).resolve().parents[1]


class CutoffDetectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx")

    def test_reference_sheet_header_rows_and_mapping(self):
        if not self.path.exists():
            self.skipTest("Classeur de référence non présent")
        result = detect(self.path.read_bytes(), self.path.name, PCA_SPEC)
        self.assertEqual((result.status, result.sheet_name, result.header_row), ("pret", "PCA", 5))
        self.assertEqual(len(result.rows), 27)
        self.assertEqual(result.total_row, 33)
        self.assertEqual(result.mapping["montant_ht"].column_index + 1, 4)
        self.assertEqual(result.rows[0]["_source_row"], 6)
        self.assertNotIn("X", result.rows[16].values())

    def test_reference_conversion_and_reconciliation(self):
        if not self.path.exists():
            self.skipTest("Classeur de référence non présent")
        detection = detect(self.path.read_bytes(), self.path.name, PCA_SPEC)
        frame = to_pca_frame(detection, options={})
        self.assertEqual(len(frame), 27)
        self.assertTrue(frame["Source"].str.startswith("Import :").all())
        calculated = apply_pca(frame, "31/08/2026")
        report = reconcile(frame, detection, "31/08/2026")
        self.assertEqual(report["ecart_ht"], -27625)
        self.assertTrue(report["coherent"] is False)  # l'écart HT est signalé
        self.assertEqual(calculated.iloc[0]["CA P/L"].__str__(), "95487.12")

    def test_csv_separator_and_mapping(self):
        content = "Titre;autre\nClient;N° facture;HT;Analytique;Début;Fin;Compte\nBPI;F-202608-1;100,00;SUTST-FR-T07;31/07/2026;30/09/2026;706\n"
        result = detect(content.encode("utf-8-sig"), "pca.csv", PCA_SPEC)
        self.assertEqual(result.status, "pret")
        self.assertEqual(len(result.rows), 1)
        frame = to_pca_frame(result, options={})
        self.assertEqual(frame.iloc[0]["Montant HT"], 100)

    def test_renamed_columns_and_missing_required(self):
        content = "Client;Numéro de facture;Montant hors taxe;Analytique;Début;Fin;Compte général\nBPI;FAE;100;SUTST-FR-T07;2026-07-01;2026-09-30;706\n"
        result = detect(content.encode("utf-8"), "renomme.csv", PCA_SPEC)
        self.assertEqual(result.status, "pret")
        bad = "Client;Début;Fin\nClient Demo;2026-07-01;2026-09-30\n"
        result = detect(bad.encode("utf-8"), "incomplet.csv", PCA_SPEC)
        self.assertIn(result.status, ("mapping_incomplet", "a_confirmer"))
        with self.assertRaises(PcaImportError):
            to_pca_frame(result)

    def test_empty_and_unsupported_files_are_explicit(self):
        with self.assertRaises(DetectionError):
            read_workbook(b"", "vide.xlsx")
        with self.assertRaisesRegex(DetectionError, "non pris en charge"):
            read_workbook(b"x", "pca.txt")

    def test_control_columns_are_not_reused_as_values(self):
        content = "Client;Montant HT;Analytique;Début;Fin;Compte;Jours;Prorata;CA P/L;PCA bilan\nBPI;100;SUTST-FR-T07;2026-07-01;2026-09-30;706;92;0,67;67;33\n"
        result = detect(content.encode("utf-8"), "controle.csv", PCA_SPEC)
        frame = to_pca_frame(result, options={})
        self.assertIsNone(frame.iloc[0]["Jours"])
        self.assertIsNone(frame.iloc[0]["PCA bilan"])


if __name__ == "__main__":
    unittest.main()
