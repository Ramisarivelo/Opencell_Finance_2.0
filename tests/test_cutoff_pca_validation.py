import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

import pandas as pd

from opencell.cutoff.pca import apply_pca
from opencell.cutoff.pca_validation import PcaValidationConfig, validate_pca


CUTOFF = date(2026, 8, 31)


def valid_row(**changes):
    row = {"Client": "DEMOCLIENTAD", "N° facture": "F-202608-1", "Montant HT": 100,
           "Code analytique": "SUTST-FR-T07", "Date début": date(2026, 7, 1),
           "Date fin": date(2026, 12, 31), "Compte": "706"}
    row.update(changes)
    return row


class PcaValidationTests(unittest.TestCase):
    def validate(self, row, config=None):
        return validate_pca(pd.DataFrame([row]), CUTOFF, config)

    def test_reference_workbook_fixture(self):
        path = Path(__file__).parent / "cutoff" / "fixtures" / "pca_aout_2026.csv"
        frame = pd.read_csv(path, sep=";", encoding="utf-8-sig")
        frame = apply_pca(frame, CUTOFF)
        result = validate_pca(frame, CUTOFF)
        self.assertFalse(result.has_blocking)
        self.assertEqual(len(result.warnings), 5)
        self.assertEqual(result.statuses.value_counts().to_dict(), {"valide": 22, "valide_avertissement": 3, "sans_pca": 2})
        self.assertEqual({item["code"] for item in result.warnings}, {"P3_AMOUNT_ZERO", "P8_INVOICE_MISSING", "P8_INVOICE_MULTIPLE", "P11_INVOICE_SHARED"})
        self.assertEqual(Decimal("966719.05"), __import__("opencell.cutoff.pca", fromlist=["compute_totals"]).compute_totals(frame)["total_pca"])

    def test_valid_and_statuses(self):
        result = self.validate(valid_row())
        self.assertFalse(result.has_blocking)
        self.assertEqual(result.statuses.iloc[0], "valide")
        self.assertIn("P10_PCA_FULL", {item["code"] for item in self.validate(valid_row(**{"Date début": date(2026, 9, 1)})).problems})

    def test_blocking_rules(self):
        cases = [
            ("P1_CLIENT_MISSING", {"Client": ""}),
            ("P2_AMOUNT_INVALID", {"Montant HT": "abc"}),
            ("P5_ACCOUNT_INVALID", {"Compte": "601"}),
            ("P6_DATE_INVALID", {"Date fin": None}),
            ("P7_PERIOD_REVERSED", {"Date début": date(2026, 12, 1), "Date fin": date(2026, 1, 1)}),
        ]
        for code, changes in cases:
            result = self.validate(valid_row(**changes))
            self.assertTrue(result.has_blocking, code)
            self.assertIn(code, {item["code"] for item in result.errors})
            self.assertEqual(result.statuses.iloc[0], "invalide")

    def test_warnings_and_information(self):
        result = self.validate(valid_row(**{"Montant HT": 0, "N° facture": ""}))
        self.assertFalse(result.has_blocking)
        self.assertEqual(result.statuses.iloc[0], "sans_pca")
        self.assertEqual({item["code"] for item in result.warnings}, {"P3_AMOUNT_ZERO", "P8_INVOICE_MISSING"})
        self.assertIn("P9_NO_PCA", {item["code"] for item in self.validate(valid_row(**{"Date fin": date(2026, 8, 1)})).problems})

    def test_fae_is_accepted_and_multiple_invoice_warns(self):
        self.assertFalse(self.validate(valid_row(**{"N° facture": "FAE"})).warnings)
        result = self.validate(valid_row(**{"N° facture": "F-202608-1 + F-202608-1"}))
        self.assertIn("P8_INVOICE_MULTIPLE", {item["code"] for item in result.warnings})

    def test_shared_invoice_warns_both_clients(self):
        frame = pd.DataFrame([valid_row(Client="DEMOCLIENTAD"), valid_row(Client="AUTRE")])
        result = validate_pca(frame, CUTOFF)
        shared = [item for item in result.warnings if item["code"] == "P11_INVOICE_SHARED"]
        self.assertEqual([item["line"] for item in shared], [1, 2])
        fae = validate_pca(pd.DataFrame([valid_row(Client="DEMOCLIENTAD", **{"N° facture": "FAE"}), valid_row(Client="AUTRE", **{"N° facture": "FAE"})]), CUTOFF)
        self.assertFalse(any(item["code"] == "P11_INVOICE_SHARED" for item in fae.warnings))

    def test_exact_duplicate_only_second_is_blocked(self):
        frame = pd.DataFrame([valid_row(), valid_row()])
        result = validate_pca(frame, CUTOFF)
        duplicate = [item for item in result.errors if item["code"] == "P13_DUPLICATE"]
        self.assertEqual([item["line"] for item in duplicate], [2])
        self.assertEqual(result.statuses.tolist(), ["valide", "invalide"])

    def test_invoice_date_check_is_configurable(self):
        row = valid_row(**{"N° facture": "F-202609-1"})
        self.assertFalse(self.validate(row).warnings)
        result = self.validate(row, PcaValidationConfig(check_invoice_month=True))
        self.assertIn("P12_INVOICE_AFTER_CUTOFF", {item["code"] for item in result.warnings})

    def test_control_column(self):
        row = valid_row(**{"Contrôle": 999})
        result = self.validate(apply_pca(pd.DataFrame([row]), CUTOFF).iloc[0].to_dict())
        self.assertIn("P15_CONTROL_MISMATCH", {item["code"] for item in result.warnings})

    def test_empty_row_is_ignored(self):
        result = validate_pca(pd.DataFrame([{}, valid_row()]), CUTOFF)
        self.assertEqual(result.statuses.tolist(), ["vide", "valide"])
        self.assertFalse(any(item["line"] == 1 for item in result.problems))


if __name__ == "__main__":
    unittest.main()
