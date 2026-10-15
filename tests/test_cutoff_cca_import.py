import io
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

import pandas as pd
from openpyxl import Workbook

from opencell.cutoff.cca import apply_cca
from opencell.cutoff.cca_import import CCA_SPEC, CcaImportError, reconcile, to_cca_frame
from opencell.cutoff.detection import detect, read_workbook


class CcaImportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx")

    def test_reference_detection_conversion_and_reconcile(self):
        if not self.path.exists():
            self.skipTest("Classeur de référence non présent")
        result = detect(self.path.read_bytes(), self.path.name, CCA_SPEC)
        self.assertEqual((result.status, result.sheet_name, result.header_row, result.type_detecte), ("pret", "CCA", 5, "cca"))
        self.assertEqual(len(result.rows), 25)
        self.assertEqual(result.total_row, 31)
        self.assertEqual(result.rows[0]["_source_row"], 6)
        self.assertEqual(result.hardcoded_cells, [{"line": 10, "column": 10, "field": "cca"}])
        frame = to_cca_frame(result)
        self.assertEqual(len(frame), 25)
        self.assertEqual(frame.iloc[0]["Ligne fichier"], 6)
        self.assertEqual(frame.iloc[1]["Date facture"], "FNP")
        self.assertIsNone(frame.iloc[0]["CCA"])
        self.assertIsNone(frame.iloc[0]["CCA forcé"])
        self.assertTrue(frame["Source"].str.startswith("Import :").all())
        report = reconcile(frame, result, date(2026, 8, 31))
        self.assertEqual(report["total_cca_recalcule"].as_tuple().exponent, -2)
        self.assertEqual(report["ecart_cca"], 24771)
        self.assertFalse(report["coherent"])
        self.assertTrue(any("Ligne 10" in alert for alert in report["alerts"]))

    def test_csv_and_renamed_columns(self):
        content = ("Titre\n" "Date facture;Tiers;Début;Fin;Compte de charge;HT;Axe analytique;Commentaire\n"
                   "FNP;DEMOCLIENTAZ;01/09/2026;30/09/2026;6168;1 234,56;SUTST-FR-T05;note\n").encode("utf-8-sig")
        result = detect(content, "cca.csv", CCA_SPEC)
        self.assertEqual(result.status, "pret")
        frame = to_cca_frame(result)
        self.assertEqual(frame.iloc[0]["Date facture"], "FNP")
        self.assertEqual(str(frame.iloc[0]["N° compte"]), "6168")
        self.assertEqual(frame.iloc[0]["Montant HT"], Decimal("1234.56"))
        self.assertEqual(frame.iloc[0]["Note"], "note")

    def test_controls_are_not_reused_as_values(self):
        content = ("Date facture;Fournisseurs;Date début;Date fin;N° compte;Montant HT;Analytique;Nombre de jours;Prorata;CCA;Note\n"
                   "01/01/2026;DEMOCLIENTAZ;01/01/2026;31/12/2026;6168;100;GAXXX;122;0,3342;33,42;\n").encode()
        result = detect(content, "controls.csv", CCA_SPEC)
        frame = to_cca_frame(result)
        self.assertIsNone(frame.iloc[0]["Jours période"])
        self.assertIsNone(frame.iloc[0]["Prorata"])
        self.assertIsNone(frame.iloc[0]["CCA"])
        self.assertEqual(frame.attrs["cca_import_controls"][0]["cca"], "33,42")

    def test_wrong_type_and_uncertain_type(self):
        pca = "Client;N° facture;Montant HT;Code analytique;Date début;Date fin\nBPI;F-1;100;ANA;01/01/2026;31/12/2026\n".encode()
        result = detect(pca, "pca.csv", CCA_SPEC)
        self.assertEqual(result.status, "type_incompatible")
        with self.assertRaises(CcaImportError):
            to_cca_frame(result)
        uncertain = "Date facture;Fournisseur;Date début;Date fin;N° compte;Montant HT;Analytique\n01/01/2026;X;01/01/2026;31/12/2026;6168;100;ANA\n".encode()
        result = detect(uncertain, "feuil1.csv", CCA_SPEC)
        self.assertEqual(result.status, "type_incertain")
        frame = to_cca_frame(result, options={"confirm_type": True})
        self.assertEqual(len(frame), 1)

    def test_missing_required_and_empty_file(self):
        missing = "Date facture;Fournisseurs;Date début;Date fin;Montant HT;Analytique\n01/01/2026;X;01/01/2026;31/12/2026;100;ANA\n".encode()
        result = detect(missing, "missing.csv", CCA_SPEC)
        self.assertEqual(result.status, "mapping_incomplet")
        with self.assertRaises(CcaImportError):
            to_cca_frame(result)
        with self.assertRaises(Exception):
            read_workbook(b"", "empty.xlsx")


if __name__ == "__main__":
    unittest.main()
