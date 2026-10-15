import tempfile
import unittest
from pathlib import Path

try:
    import openpyxl
except ImportError:  # environnement minimal : la dépendance est déclarée dans requirements.txt
    openpyxl = None

from opencell.billing.mrr_input.import_excel import import_workbook


@unittest.skipIf(openpyxl is None, "openpyxl non installé dans cet environnement")
class MRRInputImportTests(unittest.TestCase):
    def test_detects_two_scenarios_reads_a_to_f_and_recalculates(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "input.xlsx"
            workbook = openpyxl.Workbook()
            workbook.active.title = "Summary"
            for name in ("Board - Forecast", "Sales - Funnel"):
                sheet = workbook.create_sheet(name)
                for col, value in enumerate(("Client", "Projet (code)", "Produit", "Fréquence", "Mois", "MRR (€)", "MRR précédent", "New"), 1):
                    sheet.cell(4, col, value)
                sheet.cell(5, 1, "Client A")
                sheet.cell(5, 2, "P1")
                sheet.cell(5, 3, "Produit")
                sheet.cell(5, 4, "Monthly")
                sheet.cell(5, 5, "01/2026")
                sheet.cell(5, 6, 100)
                sheet.cell(6, 1, "Client A")
                sheet.cell(6, 2, "P1")
                sheet.cell(6, 3, "Produit")
                sheet.cell(6, 4, "Monthly")
                sheet.cell(6, 5, "02/2026")
                sheet.cell(6, 6, 150)
            workbook.save(path)
            result = import_workbook(path)
            self.assertTrue(result.valid)
            self.assertEqual(result.scenario_counts, {"BC": 2, "MC": 2})
            self.assertEqual(len(result.calculated_rows), 4)
            self.assertEqual(str(result.calculated_rows[1].upsell), "50.00")
            self.assertEqual(result.report()["summary_ref_errors"], 0)


if __name__ == "__main__":
    unittest.main()
