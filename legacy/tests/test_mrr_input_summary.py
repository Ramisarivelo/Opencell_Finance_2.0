import unittest

try:
    import pandas  # noqa: F401
except ImportError:
    pandas = None

from opencell.billing.mrr_input import MRRInputRow


@unittest.skipIf(pandas is None, "pandas non installé dans cet environnement")
class SummaryTests(unittest.TestCase):
    def test_stock_and_flow_totals_are_separate(self):
        from opencell.billing.mrr_input.calculations import calculate_mrr
        from opencell.billing.mrr_input.summary import build_summary
        rows = [MRRInputRow("BC", "A", "P", "X", "Monthly", "2026-01", "100", "0"),
                MRRInputRow("BC", "A", "P", "X", "Monthly", "2026-02", "150")]
        calc = calculate_mrr(rows)
        summary = build_summary(rows, calc.rows, calculation_issues=calc.issues)
        self.assertEqual(str(summary.scenario_totals.iloc[0]["MRR stock final"]), "150.00")
        self.assertEqual(str(summary.scenario_totals.iloc[0]["Upsell cumulé"]), "50.00")
        self.assertEqual(summary.controls.loc[summary.controls["Contrôle"] == "Doublons identité/scénario/mois", "Nombre"].iloc[0], 0)


if __name__ == "__main__":
    unittest.main()
