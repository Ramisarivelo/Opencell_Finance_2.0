import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

import pandas as pd

from opencell.integrations.pennylane.generation import generate_accounting_entry


class PennylaneGenerationTests(unittest.TestCase):
    closing = date(2026, 8, 31)

    def test_pca_generation_is_balanced_and_traceable(self):
        frame = pd.read_csv(Path(__file__).parent / "cutoff/fixtures/pca_aout_2026.csv", sep=";")
        frame["Source"] = ["Pennylane : pca-1"] + [""] * (len(frame) - 1)
        result = generate_accounting_entry("PCA", frame, self.closing)
        self.assertTrue(result.export_allowed)
        self.assertTrue(result.metadata["equilibre"])
        self.assertEqual(result.metadata["module"], "PCA")
        self.assertEqual(result.metadata["extourne_mode"], "automatic")
        self.assertIn("Source", result.journal.columns)
        self.assertIn("pennylane_entry_id", result.journal.columns)
        self.assertEqual(result.audit_event["event"], "accounting_generation")

    def test_blocking_validation_disables_export_and_keeps_preview(self):
        frame = pd.DataFrame([{"Client": "A", "N° facture": "1", "Montant HT": 100, "Date début": "31/08/2026", "Date fin": "31/08/2026", "Compte": ""}])
        result = generate_accounting_entry("PCA", frame, self.closing)
        self.assertFalse(result.export_allowed)
        self.assertFalse(result.metadata["export_allowed"])
        self.assertGreaterEqual(result.metadata["invalid_line_count"], 1)

    def test_invalid_extourne_mode_is_rejected(self):
        with self.assertRaises(ValueError):
            generate_accounting_entry("PCA", pd.DataFrame(), self.closing, extourne_mode="unknown")


if __name__ == "__main__":
    unittest.main()
