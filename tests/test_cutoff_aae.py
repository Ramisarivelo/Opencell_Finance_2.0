"""Tests du moteur de calcul AAE (tâche 3)."""
import unittest
from decimal import Decimal
from pathlib import Path

import pandas as pd

from opencell.cutoff.aae import apply_aae, compute_row, compute_totals
from opencell.cutoff.referentiel import load_vat_referential


ROOT = Path(__file__).resolve().parents[1]


class AaeCalculationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.referentiel = load_vat_referential({
            "DEMOCLIENTAZ": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAA": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAC": {"soumis_tva": "non", "taux": "0"},
            "DEMOCLIENTAL": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAF": {"soumis_tva": "oui", "taux": "20%"},
        })
        cls.raw = pd.read_csv(ROOT / "tests" / "cutoff" / "fixtures" / "aae_aout_2026.csv", sep=";", encoding="utf-8-sig")

    def test_reference_values_and_totals(self):
        frame = apply_aae(self.raw, self.referentiel)
        expected_vat = [Decimal("1000.00"), Decimal("246.91"), Decimal("0.00"), Decimal("20.01"), Decimal("2500.00")]
        expected_ttc = [Decimal("6000.00"), Decimal("1481.47"), Decimal("3333.33"), Decimal("120.06"), Decimal("15000.00")]
        self.assertEqual(frame["TVA"].tolist(), expected_vat)
        self.assertEqual(frame["TTC"].tolist(), expected_ttc)
        totals = compute_totals(frame)
        self.assertEqual(totals["total_ht"], Decimal("22167.94"))
        self.assertEqual(totals["total_tva"], Decimal("3766.92"))
        self.assertEqual(totals["total_ttc"], Decimal("25934.86"))
        self.assertTrue(totals["coherent"])

    def test_rate_input_formats_have_same_result(self):
        for value in ("0,2", "0.2", "20", "20 %"):
            row = compute_row({"Client": "DEMOCLIENTAA", "Montant HT": "1234,56", "TVA %": value}, self.referentiel)
            self.assertEqual(row["TVA"], Decimal("246.91"))

    def test_unknown_client_without_rate_stays_empty(self):
        row = compute_row({"Client": "NOUVEAU", "Montant HT": 100}, self.referentiel)
        self.assertIsNone(row["TVA %"])
        self.assertIsNone(row["TVA"])
        self.assertIsNone(row["TTC"])

    def test_unknown_client_with_rate_and_non_subject_client(self):
        unknown = compute_row({"Client": "NOUVEAU", "Montant HT": 100, "TVA %": "20 %"}, self.referentiel)
        self.assertEqual(unknown["TVA"], Decimal("20.00"))
        export = compute_row({"Client": "DEMOCLIENTAC", "Montant HT": "3333,33"}, self.referentiel)
        self.assertEqual(export["TVA"], Decimal("0.00"))
        self.assertEqual(export["TTC"], Decimal("3333.33"))

    def test_idempotence_custom_columns_and_capacity(self):
        frame = self.raw.assign(Commentaire="note")
        once = apply_aae(frame, self.referentiel)
        twice = apply_aae(once, self.referentiel)
        pd.testing.assert_frame_equal(once, twice)
        extended = pd.concat([once] * 4, ignore_index=True)
        totals = compute_totals(extended)
        self.assertEqual(totals["total_ht"], Decimal("88671.76"))
        self.assertIn("Commentaire", once.columns)


if __name__ == "__main__":
    unittest.main()
