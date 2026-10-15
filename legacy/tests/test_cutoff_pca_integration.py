"""Recette de bout en bout PCA, indépendante de Streamlit (tâche 11)."""
import unittest
from datetime import date
from io import BytesIO
from pathlib import Path

import openpyxl
from opencell.cutoff.detection import detect
from opencell.cutoff.pca import apply_pca, compute_totals
from opencell.cutoff.pca_import import PCA_SPEC, to_pca_frame
from opencell.cutoff.pca_journal import build_pca_journal, check_balance
from opencell.cutoff.pca_validation import validate_pca
from opencell.export.excel import export_pca


REFERENCE = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx")


class PcaEndToEndTests(unittest.TestCase):
    def test_reference_file_to_export_and_reopen(self):
        if not REFERENCE.exists():
            self.skipTest("Fichier de référence absent")
        detected = detect(REFERENCE.read_bytes(), REFERENCE.name, PCA_SPEC)
        self.assertEqual((detected.sheet_name, detected.header_row, len(detected.rows)), ("PCA", 5, 27))
        frame = apply_pca(to_pca_frame(detected), date(2026, 8, 31))
        validation = validate_pca(frame, date(2026, 8, 31))
        self.assertFalse(validation.has_blocking)
        self.assertEqual(frame["Source"].iloc[0], f"Import : {REFERENCE.name}")
        self.assertEqual(frame["Ligne fichier"].iloc[[0, -1]].tolist(), [6, 32])
        self.assertEqual(compute_totals(frame)["total_ht"], 2909659)
        journal = build_pca_journal(frame, date(2026, 8, 31), validation)
        self.assertEqual(len(journal), 50)
        self.assertEqual(check_balance(journal)["ecart"], 0)
        content = export_pca(frame, journal, sheets="both", report=detected)
        workbook = openpyxl.load_workbook(BytesIO(content), data_only=False)
        self.assertEqual(workbook.sheetnames, ["PCA_Input", "PCA_Ecriture", "PCA_Import_Rapport"])
        self.assertEqual(workbook["PCA_Ecriture"]["A2"].value.date(), date(2026, 8, 31))
        workbook.close()

    def test_closing_change_updates_piece_label_and_amounts(self):
        rows = [{"Client": "Client", "N° facture": "F-1", "Montant HT": 100,
                 "Code analytique": "ABC-FR-XXX", "Date début": date(2026, 9, 1),
                 "Date fin": date(2026, 12, 31), "Compte": "706"}]
        import pandas as pd
        frame = apply_pca(pd.DataFrame(rows), date(2026, 9, 30))
        validation = validate_pca(frame, date(2026, 9, 30))
        journal = build_pca_journal(frame, date(2026, 9, 30), validation)
        self.assertEqual(set(journal["Libellé de pièce"]), {"PCA 9"})
        self.assertEqual(check_balance(journal)["ecart"], 0)


if __name__ == "__main__":
    unittest.main()
