import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path
import pandas as pd
from opencell.cutoff.fae import apply_computations
from opencell.cutoff.referentiel import load_vat_referential
from opencell.cutoff.validation import ValidationConfig, validate_fae

ROOT = Path(__file__).resolve().parents[1]

class FaeValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = load_vat_referential(ROOT / "tests" / "cutoff" / "fixtures" / "clients_vat.csv")
        raw = pd.read_csv(ROOT / "tests" / "cutoff" / "fixtures" / "fae_aout_2026.csv", sep=";", encoding="utf-8-sig")
        cls.frame = apply_computations(raw, cls.ref)

    def test_reference_has_expected_warnings_and_statuses(self):
        result = validate_fae(self.frame, "31/08/2026", self.ref)
        self.assertFalse(result.has_blocking)
        self.assertEqual(len(result.errors), 0)
        self.assertEqual(len(result.warnings), 25)
        self.assertEqual(result.statuses.tolist(), ["valide_avertissement"] * 18)
        self.assertEqual(sum(p["code"] == "V11_PERIOD_MISSING" for p in result.warnings), 18)
        self.assertEqual(sum(p["code"] == "V8_INVOICE_DATE_MISSING" for p in result.warnings), 7)

    def test_each_blocking_rule(self):
        cases = [
            ({"Client": "", "Montant HT": 1, "Code analytique": "A", "N° compte": 706}, "V1_CLIENT_MISSING"),
            ({"Client": "DEMOCLIENTAD", "Montant HT": "abc", "Code analytique": "A", "N° compte": 706}, "V3_AMOUNT_INVALID"),
            ({"Client": "DEMOCLIENTAD", "Montant HT": -1, "Code analytique": "A", "N° compte": 706}, "V4_AMOUNT_NEGATIVE"),
            ({"Client": "DEMOCLIENTAD", "Montant HT": 1, "Code analytique": "A", "N° compte": 601}, "V6_ACCOUNT_INVALID"),
            ({"Client": "DEMOCLIENTAD", "Montant HT": 1, "Code analytique": "A", "N° compte": 706, "TVA %": 0}, "V7_VAT_MISMATCH"),
            ({"Client": "DEMOCLIENTAD", "Montant HT": 1, "Code analytique": "A", "N° compte": 706, "Date début": "10/09/2026"}, "V9_START_AFTER_CUTOFF"),
            ({"Client": "DEMOCLIENTAD", "Montant HT": 1, "Code analytique": "A", "N° compte": 706, "Date début": "30/08/2026", "Date fin": "01/08/2026"}, "V10_PERIOD_REVERSED"),
        ]
        for row, expected in cases:
            frame = pd.DataFrame([row])
            result = validate_fae(frame, "31/08/2026", self.ref)
            self.assertTrue(result.has_blocking, expected)
            self.assertIn(expected, {p["code"] for p in result.errors}, row)
            self.assertEqual(result.statuses.iloc[0], "invalide")

    def test_analytic_code_is_optional(self):
        result = validate_fae(pd.DataFrame([{
            "Client": "DEMOCLIENTAD", "Montant HT": 100, "Code analytique": "",
            "N° compte": 706, "Date début": "01/08/2026", "Date fin": "31/08/2026",
        }]), "31/08/2026", self.ref)
        self.assertFalse(result.has_blocking)
        self.assertNotIn("V5_ANALYTIC_MISSING", {p["code"] for p in result.problems})

    def test_new_client_uses_default_vat_without_blocking(self):
        row = {"Client": "RAKOTO", "Montant HT": 100, "Code analytique": "A", "N° compte": 706}
        computed = apply_computations(pd.DataFrame([row]), self.ref)
        self.assertEqual(computed.iloc[0]["TVA %"], Decimal("0.20"))
        self.assertEqual(computed.iloc[0]["TVA"], Decimal("20.00"))
        result = validate_fae(computed, "31/08/2026", self.ref)
        self.assertFalse(result.has_blocking)
        self.assertEqual(result.statuses.iloc[0], "valide_avertissement")
        self.assertIn("V2_CLIENT_UNKNOWN", {p["code"] for p in result.warnings})

    def test_new_client_can_override_default_vat(self):
        row = {"Client": "RAKOTO", "Montant HT": 100, "TVA %": "0 %", "Code analytique": "A", "N° compte": 706}
        computed = apply_computations(pd.DataFrame([row]), self.ref)
        self.assertEqual(computed.iloc[0]["TVA %"], Decimal("0"))
        self.assertEqual(computed.iloc[0]["TVA"], Decimal("0.00"))
        result = validate_fae(computed, "31/08/2026", self.ref)
        self.assertFalse(result.has_blocking)

    def test_exclusion_is_non_blocking(self):
        row = {"Client": "DEMOCLIENTAD", "Montant HT": 1, "Code analytique": "A", "N° compte": 706, "Date facturation anticipée": "15/08/2026"}
        result = validate_fae(pd.DataFrame([row]), "31/08/2026", self.ref)
        self.assertFalse(result.has_blocking)
        self.assertEqual(result.statuses.iloc[0], "exclue")
        self.assertIn("antérieure", result.warnings[0]["message"])

    def test_zero_warning_and_negative_config(self):
        row = {"Client": "DEMOCLIENTAD", "Montant HT": 0, "Code analytique": "A", "N° compte": 706, "Date facturation anticipée": "15/09/2026"}
        result = validate_fae(pd.DataFrame([row]), "31/08/2026", self.ref)
        self.assertFalse(result.has_blocking)
        self.assertIn("V4_AMOUNT_ZERO", {p["code"] for p in result.warnings})
        result = validate_fae(pd.DataFrame([{**row, "Montant HT": -1}]), "31/08/2026", self.ref,
                              ValidationConfig(allow_negative_amounts=True))
        self.assertFalse(result.has_blocking)

    def test_duplicate_only_second_row(self):
        row = {"Client": "DEMOCLIENTAD", "Libellé facture": "Support", "Montant HT": 100, "Code analytique": "A", "N° compte": 706}
        result = validate_fae(pd.DataFrame([row, row]), "31/08/2026", self.ref)
        duplicate = [p for p in result.problems if p["code"] == "V12_DUPLICATE"]
        self.assertEqual([p["line"] for p in duplicate], [2])
        self.assertEqual(result.statuses.tolist(), ["valide_avertissement", "invalide"])

    def test_empty_row_is_ignored(self):
        frame = pd.DataFrame([{}, {"Client": "DEMOCLIENTAD", "Montant HT": 1, "Code analytique": "A", "N° compte": 706}])
        result = validate_fae(frame, "31/08/2026", self.ref)
        self.assertEqual(result.statuses.iloc[0], "vide")
        self.assertEqual(result.statuses.iloc[1], "valide_avertissement")
        self.assertFalse(any(p["line"] == 1 for p in result.problems))

if __name__ == "__main__": unittest.main()
