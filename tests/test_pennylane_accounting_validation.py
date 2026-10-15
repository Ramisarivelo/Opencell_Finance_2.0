import unittest
from datetime import date
from decimal import Decimal

import pandas as pd

from opencell.integrations.pennylane.accounting_validation import validate_accounting_grid


class PennylaneAccountingValidationTests(unittest.TestCase):
    closing = date(2026, 8, 31)

    def valid_frame(self):
        return pd.DataFrame([
            {"Date": "31/08/2026", "Code journal": "SIT", "N° compte": "706", "Débit": 100, "Crédit": 0, "Devise": "EUR"},
            {"Date": "31/08/2026", "Code journal": "SIT", "N° compte": "411", "Débit": 0, "Crédit": 100, "Devise": "EUR"},
        ])

    def test_balanced_frame_is_valid_and_rounded_to_cent(self):
        result = validate_accounting_grid(self.valid_frame(), self.closing, allowed_accounts={"706", "411"})
        self.assertTrue(result.valid)
        self.assertEqual(result.total_debit, Decimal("100.00"))
        self.assertEqual(result.total_credit, Decimal("100.00"))
        self.assertEqual(result.difference, Decimal("0.00"))

    def test_unbalanced_and_dual_side_lines_are_blocking(self):
        frame = self.valid_frame()
        frame.loc[0, "Débit"] = 110
        frame.loc[0, "Crédit"] = 10
        frame.loc[1, "Crédit"] = 90
        result = validate_accounting_grid(frame, self.closing)
        codes = {issue.code for issue in result.issues}
        self.assertFalse(result.valid)
        self.assertIn("DEBIT_CREDIT_BOTH", codes)
        self.assertIn("UNBALANCED_ENTRY", codes)

    def test_invalid_period_negative_currency_account_and_vat(self):
        frame = self.valid_frame().iloc[:1].copy()
        frame["Date"] = "01/09/2026"
        frame["Débit"] = -1
        frame["Devise"] = "USD"
        frame["TVA %"] = 5
        result = validate_accounting_grid(frame, self.closing, allowed_accounts={"706"}, vat_required=True)
        codes = {issue.code for issue in result.issues}
        self.assertFalse(result.valid)
        self.assertTrue({"PERIOD_MISMATCH", "NEGATIVE_AMOUNT", "INVALID_CURRENCY", "VAT_MISMATCH"}.issubset(codes))

    def test_missing_columns_and_duplicate_are_explicit(self):
        missing = validate_accounting_grid(pd.DataFrame({"Date": ["31/08/2026"]}), self.closing)
        self.assertIn("MISSING_COLUMN", {issue.code for issue in missing.issues})
        duplicate = pd.concat([self.valid_frame().iloc[[0]], self.valid_frame().iloc[[0]]], ignore_index=True)
        result = validate_accounting_grid(duplicate, self.closing)
        self.assertIn("DUPLICATE_LINE", {issue.code for issue in result.issues})


if __name__ == "__main__":
    unittest.main()
