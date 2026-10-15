import unittest
from datetime import date
from decimal import Decimal

import pandas as pd

from opencell.cutoff.cca import apply_cca
from opencell.cutoff.cca_validation import CcaValidationConfig, validate_cca


CLOSE = date(2026, 8, 31)


def row(**overrides):
    value = {
        "Date facture": date(2026, 4, 1),
        "Fournisseur": "FOURNISSEUR",
        "Date début": date(2026, 1, 1),
        "Date fin": date(2026, 12, 31),
        "N° compte": "6168",
        "Montant HT": "100,00",
        "Analytique": "GAXXX",
        "Note": "",
    }
    value.update(overrides)
    return value


class CcaValidationTests(unittest.TestCase):
    def result(self, *rows):
        return validate_cca(pd.DataFrame(list(rows)), CLOSE)

    def test_valid_and_statuses(self):
        result = self.result(row())
        self.assertFalse(result.has_blocking)
        self.assertEqual(result.statuses.iloc[0], "valide")

    def test_required_fields_and_amount_rules(self):
        result = self.result(row(Fournisseur="", Analytique="", **{"Montant HT": "abc", "N° compte": "6"}))
        self.assertTrue(result.has_blocking)
        codes = {item["code"] for item in result.errors}
        self.assertTrue({"K1_SUPPLIER_MISSING", "K2_AMOUNT_INVALID", "K4_ACCOUNT_INVALID"} <= codes)
        zero = self.result(row(**{"Montant HT": "0"}))
        self.assertIn("K2_AMOUNT_ZERO", {item["code"] for item in zero.warnings})

    def test_account_486_and_negative(self):
        result = self.result(row(**{"N° compte": "486"}))
        error = next(item for item in result.errors if item["code"] == "K4_ACCOUNT_INVALID")
        self.assertIn("486 est ajouté automatiquement", error["message"])
        negative = self.result(row(**{"Montant HT": "-1"}))
        self.assertIn("K2_AMOUNT_NEGATIVE", {item["code"] for item in negative.errors})
        accepted = self.result(row(**{"Montant HT": "-1"}),)
        relaxed = validate_cca(pd.DataFrame([row(**{"Montant HT": "-1"})]), CLOSE, {"reject_negative_ht": False})
        self.assertNotIn("K2_AMOUNT_NEGATIVE", {item["code"] for item in relaxed.errors})

    def test_period_and_invoice_rules(self):
        reversed_period = self.result(row(**{"Date début": date(2027, 1, 1), "Date fin": date(2026, 1, 1)}))
        self.assertIn("K6_PERIOD_REVERSED", {item["code"] for item in reversed_period.errors})
        invalid_invoice = self.result(row(**{"Date facture": "n/a"}))
        self.assertIn("K10_INVOICE_INVALID", {item["code"] for item in invalid_invoice.errors})
        missing_invoice = self.result(row(**{"Date facture": None}))
        self.assertIn("K10_INVOICE_MISSING", {item["code"] for item in missing_invoice.warnings})
        future_invoice = self.result(row(**{"Date facture": date(2026, 9, 1)}))
        self.assertIn("K10_INVOICE_AFTER_CUTOFF", {item["code"] for item in future_invoice.warnings})
        fnp = self.result(row(**{"Date facture": "FNP"}))
        self.assertFalse(fnp.has_blocking)
        self.assertIn("K10_INVOICE_FNP", {item["code"] for item in fnp.problems})

    def test_period_info_long_and_without_cca(self):
        finished = self.result(row(**{"Date début": date(2026, 1, 1), "Date fin": date(2026, 1, 31)}))
        self.assertEqual(finished.statuses.iloc[0], "sans_cca")
        self.assertIn("K7_NO_CCA", {item["code"] for item in finished.problems})
        future = self.result(row(**{"Date début": date(2026, 9, 1), "Date fin": date(2026, 9, 30)}))
        self.assertIn("K8_CCA_FULL", {item["code"] for item in future.problems})
        long = self.result(row(**{"Date début": date(2026, 1, 1), "Date fin": date(2028, 12, 31)}))
        self.assertIn("K9_LONG_PERIOD", {item["code"] for item in long.warnings})

    def test_forcing_rules(self):
        too_high = self.result(row(**{"CCA forcé": "101"}))
        self.assertIn("K11_FORCE_RANGE", {item["code"] for item in too_high.errors})
        no_note = self.result(row(**{"CCA forcé": "10"}))
        self.assertIn("K11_FORCE_NOTE_MISSING", {item["code"] for item in no_note.errors})
        justified = self.result(row(**{"CCA forcé": "10", "Note": "Ajustement validé"}))
        self.assertFalse(justified.has_blocking)
        self.assertIn("K11_FORCE_APPLIED", {item["code"] for item in justified.warnings})
        disabled = validate_cca(pd.DataFrame([row(**{"CCA forcé": "101"})]), CLOSE, {"force_enabled": False})
        self.assertNotIn("K11_FORCE_RANGE", {item["code"] for item in disabled.errors})

    def test_exact_duplicate_only_second_line(self):
        result = self.result(row(), row())
        duplicates = [item for item in result.problems if item["code"] == "K12_DUPLICATE"]
        self.assertEqual([item["line"] for item in duplicates], [2])
        different_supplier = self.result(row(), row(Fournisseur="AUTRE"))
        self.assertFalse(any(item["code"] == "K12_DUPLICATE" for item in different_supplier.problems))

    def test_control_mismatch_and_calculated_status(self):
        frame = pd.DataFrame([row(**{"CCA fichier": "1"})])
        calculated = apply_cca(frame, CLOSE)
        result = validate_cca(calculated, CLOSE)
        self.assertIn("K14_CONTROL_MISMATCH", {item["code"] for item in result.warnings})


if __name__ == "__main__":
    unittest.main()
