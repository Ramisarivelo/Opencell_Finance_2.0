"""La tâche 12 reste déléguée au logiciel comptable."""
import unittest
from datetime import date
from io import BytesIO
from pathlib import Path

import openpyxl
import pandas as pd

from opencell.cutoff.pca import apply_pca
from opencell.cutoff.pca_journal import build_pca_journal
from opencell.cutoff.pca_validation import validate_pca
from opencell.export.excel import export_pca


class PcaReversalPolicyTests(unittest.TestCase):
    def test_export_does_not_create_duplicate_reversal_sheet(self):
        frame = apply_pca(pd.DataFrame([{
            "Client": "Client", "N° facture": "F-1", "Montant HT": 100,
            "Code analytique": "ABC-FR-XXX", "Date début": date(2026, 8, 1),
            "Date fin": date(2026, 12, 31), "Compte": "706",
        }]), date(2026, 8, 31))
        validation = validate_pca(frame, date(2026, 8, 31))
        journal = build_pca_journal(frame, date(2026, 8, 31), validation)
        workbook = openpyxl.load_workbook(BytesIO(export_pca(frame, journal)), data_only=False)
        self.assertEqual(workbook.sheetnames, ["PCA_Input", "PCA_Ecriture"])
        self.assertNotIn("PCA_Extourne", workbook.sheetnames)
        workbook.close()


if __name__ == "__main__":
    unittest.main()
