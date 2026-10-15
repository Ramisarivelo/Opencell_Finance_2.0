import unittest
from io import BytesIO
from pathlib import Path

import pandas as pd

from opencell.cutoff.importer import FaeImportError, explain_import_error, load_fae_upload
from opencell.cutoff.schema import REQUIRED_COLUMNS

ROOT = Path(__file__).resolve().parents[1]


class FaeImporterTests(unittest.TestCase):
    def test_csv_fixture_is_normalized(self):
        path = ROOT / "tests/cutoff/fixtures/fae_aout_2026.csv"
        rows, info = load_fae_upload(path.read_bytes(), path.name)
        self.assertEqual(len(rows), 18)
        self.assertEqual(info["source_sheet"], "CSV")
        self.assertTrue(set(REQUIRED_COLUMNS).issubset(rows.columns))
        self.assertIn("TVA", rows.columns)

    def test_reference_excel_detects_fae_sheet_and_ignores_total(self):
        path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx")
        if not path.exists():
            self.skipTest("Classeur de référence non présent sur cet environnement")
        rows, info = load_fae_upload(path.read_bytes(), path.name)
        self.assertEqual(info["source_sheet"], "FAE ")
        self.assertEqual(len(rows), 18)
        self.assertNotIn("TOTAL FAE", rows["Client"].astype(str).str.upper().tolist())

    def test_missing_required_column_is_explicit(self):
        content = b"Client;Montant HT\nBPI;100\n"
        with self.assertRaisesRegex(FaeImportError, "En-tête FAE introuvable"):
            load_fae_upload(content, "incomplet.csv")

    def test_unsupported_format_is_rejected(self):
        with self.assertRaisesRegex(FaeImportError, "non pris en charge"):
            load_fae_upload(b"data", "fae.txt")

    def test_excel_scans_all_sheets_when_first_sheet_is_not_fae(self):
        buffer = BytesIO()
        with pd.ExcelWriter(buffer, engine="openpyxl") as writer:
            pd.DataFrame([["Notes"], ["aucune saisie ici"]]).to_excel(writer, sheet_name="PCA", header=False, index=False)
            pd.DataFrame([
                ["Client", "Libellé facture", "Montant HT", "Code analytique", "N° compte"],
                ["DEMOCLIENTAD", "Support annuel", 100, "SUTST-FR-T09", "706"],
            ]).to_excel(writer, sheet_name="Saisie", header=False, index=False)
        rows, info = load_fae_upload(buffer.getvalue(), "multi-feuilles.xlsx")
        self.assertEqual(info["source_sheet"], "Saisie")
        self.assertEqual(len(rows), 1)

    def test_error_explanation_contains_reason_and_solution(self):
        message = explain_import_error(FaeImportError("Aucun tableau FAE détecté dans test.xlsx"))
        self.assertIn("Raison :", message)
        self.assertIn("Solution :", message)


if __name__ == "__main__":
    unittest.main()
