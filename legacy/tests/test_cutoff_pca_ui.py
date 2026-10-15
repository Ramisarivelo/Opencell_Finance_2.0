import unittest
from datetime import date

import pandas as pd

from opencell.ui.pages.cut_off_pca import editor_frame, recalculate_pca_frame


class PcaUiCalculationTests(unittest.TestCase):
    def test_recalculate_frame_for_reference_manual_entry(self):
        source = pd.DataFrame([{
            "Client": "DEMOCLIENTAB", "N° facture": "F-202512-9006", "Montant HT": 127200,
            "Code analytique": "SUTST-FR-T05", "Date début": date(2025, 12, 1),
            "Date fin": date(2026, 11, 30), "Compte": "706", "Source": "Manuel",
        }])
        result = recalculate_pca_frame(source, date(2026, 8, 31))
        self.assertEqual(result.iloc[0]["Jours"], 365)
        self.assertEqual(result.iloc[0]["CA P/L"].__str__(), "95487.12")
        self.assertEqual(result.iloc[0]["PCA bilan"].__str__(), "31712.88")

    def test_editor_frame_displays_prorata_as_percentage(self):
        source = pd.DataFrame([{"Prorata": __import__("decimal").Decimal("0.7507"), "Montant HT": __import__("decimal").Decimal("127200") }])
        view = editor_frame(source, {})
        self.assertEqual(view.iloc[0]["Prorata"], "75.07 %")
        self.assertEqual(float(view.iloc[0]["Montant HT"]), 127200.0)


if __name__ == "__main__":
    unittest.main()
