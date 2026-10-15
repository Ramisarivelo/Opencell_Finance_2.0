import unittest
from datetime import date
from decimal import Decimal

import pandas as pd

from opencell.cutoff.pca import apply_pca, compute_row, compute_totals, elapsed_days, period_days


CUTOFF = date(2026, 8, 31)


class PcaCalculationTests(unittest.TestCase):
    def row(self, amount, start, end):
        return {"Client": "Test", "Montant HT": amount, "Date début": start, "Date fin": end}

    def test_period_and_elapsed_days(self):
        self.assertEqual(period_days(date(2025, 12, 1), date(2026, 11, 30)), 365)
        self.assertEqual(elapsed_days(date(2025, 12, 1), date(2026, 11, 30), CUTOFF), 274)
        self.assertEqual(elapsed_days(date(2026, 9, 13), date(2027, 2, 28), CUTOFF), 0)
        self.assertEqual(elapsed_days(date(2026, 2, 1), date(2026, 7, 31), CUTOFF), 181)
        self.assertEqual(elapsed_days(CUTOFF, date(2026, 9, 30), CUTOFF), 1)
        self.assertEqual(elapsed_days(date(2026, 8, 1), CUTOFF, CUTOFF), 31)
        self.assertEqual(period_days(date(2028, 2, 1), date(2028, 2, 29)), 29)

    def test_reference_rows(self):
        bab = compute_row(self.row("127200", date(2025, 12, 1), date(2026, 11, 30)), CUTOFF)
        self.assertEqual(bab["jours"], 365)
        self.assertEqual(bab["ecoules"], 274)
        self.assertEqual(bab["prorata"], Decimal("0.7507"))
        self.assertEqual(bab["ca_pl"], Decimal("95487.12"))
        self.assertEqual(bab["pca_bilan"], Decimal("31712.88"))
        future = compute_row(self.row(41517, date(2026, 9, 13), date(2027, 2, 28)), CUTOFF)
        self.assertEqual((future["ca_pl"], future["pca_bilan"]), (Decimal("0.00"), Decimal("41517.00")))
        ended = compute_row(self.row(20000, date(2026, 2, 1), date(2026, 7, 31)), CUTOFF)
        self.assertEqual((ended["ecoules"], ended["ca_pl"], ended["pca_bilan"]), (181, Decimal("20000.00"), Decimal("0.00")))
        met = compute_row(self.row(27625, date(2026, 7, 1), date(2027, 6, 30)), CUTOFF)
        self.assertEqual((met["ca_pl"], met["pca_bilan"]), (Decimal("4692.47"), Decimal("22932.53")))

    def test_invalid_or_missing_values_return_none(self):
        self.assertIsNone(compute_row(self.row(100, date(2026, 9, 1), date(2026, 8, 1)), CUTOFF)["ca_pl"])
        self.assertEqual(compute_row(self.row(None, date(2026, 1, 1), date(2026, 1, 2)), CUTOFF),
                         {"jours": None, "ecoules": None, "prorata": None, "ca_pl": None, "pca_bilan": None})
        self.assertIsNone(compute_row({"Montant HT": 100}, CUTOFF)["pca_bilan"])

    def test_apply_is_idempotent_and_preserves_custom_columns(self):
        source = pd.DataFrame([
            self.row(127200, date(2025, 12, 1), date(2026, 11, 30)) | {"Commentaire": "x"},
            self.row(0, date(2026, 7, 12), date(2027, 7, 11)) | {"Commentaire": "y"},
        ])
        once = apply_pca(source, CUTOFF)
        twice = apply_pca(once, CUTOFF)
        pd.testing.assert_frame_equal(once, twice)
        self.assertEqual(list(once["Commentaire"]), ["x", "y"])
        self.assertEqual(once.iloc[0]["CA P/L"], Decimal("95487.12"))

    def test_totals_and_coherence(self):
        frame = apply_pca(pd.DataFrame([
            self.row(127200, date(2025, 12, 1), date(2026, 11, 30)),
            self.row(27625, date(2026, 7, 1), date(2027, 6, 30)),
        ]), CUTOFF)
        totals = compute_totals(frame)
        self.assertEqual(totals["total_ht"], Decimal("154825.00"))
        self.assertEqual(totals["total_ca"], Decimal("100179.59"))
        self.assertEqual(totals["total_pca"], Decimal("54645.41"))
        self.assertTrue(totals["coherent"])

    def test_closing_change_recalculates(self):
        row = self.row(127200, date(2025, 12, 1), date(2026, 11, 30))
        result = compute_row(row, date(2026, 9, 30))
        self.assertEqual(result["ecoules"], 304)


if __name__ == "__main__":
    unittest.main()
