import unittest
from datetime import date

import pandas as pd

from opencell.cutoff.fnp import apply_fnp
from opencell.cutoff.fnp_validation import FnpValidationConfig, validate_fnp

CLOSE = date(2026, 8, 31)


def base(**values):
    return {"Description": "Ligne", "N° compte": "62266", "Analytique": "GAXXX",
            "Calcul HT": "", "Montant HT": 100, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "", **values}


class FnpValidationTests(unittest.TestCase):
    def test_reference_statuses_and_single_warning(self):
        expressions = ["0", "15000/12*8", "130000*0.5*8/12", "69000*0.5*8/12",
                      "69000*0.5*8/12", "40000*0.5*8/12", "40000*0.5*8/12", "9000/12*8",
                      "0", "0", "13500/12*5", "0", "0", "3600", "21*260", "0", "0",
                      "15066.67", "0", "504", "100+210+661", "0", "1297.86", "111"]
        zero = {1, 9, 10, 12, 13, 16, 17, 19, 22}
        frame = pd.DataFrame([base(Description=f"Ligne {i}", **{"Calcul HT": expr,
            "Montant HT": 0, "Taux TVA (%)": 0 if i in {14, 15, 21, 23, 24} else 20,
            "TVA forcée": 0 if i == 11 else None,
            "Note": "Taxe hors TVA" if i == 11 else ""}) for i, expr in enumerate(expressions, 1)])
        calculated = apply_fnp(frame, CLOSE)
        result = validate_fnp(calculated, CLOSE)
        self.assertFalse(result.has_blocking)
        self.assertEqual(sum(p["severity"] == "avertissement" for p in result.problems), 1)
        self.assertEqual(sum(result.statuses == "sans_fnp"), 9)
        self.assertEqual(sum(result.statuses == "valide"), 14)
        self.assertEqual(sum(result.statuses == "valide_avertissement"), 1)
        self.assertEqual(sum(p["severity"] == "avertissement" for p in result.problems), 1)
        self.assertEqual(sum(p["code"] == "N6_VAT_ZERO" for p in result.problems), 5)

    def test_required_fields_and_accounts(self):
        for changes, code in [({"Description": ""}, "N1_DESCRIPTION_MISSING"),
                              ({"Montant HT": "x"}, "N2_AMOUNT_INVALID"),
                              ({"Montant HT": -1}, "N2_AMOUNT_NEGATIVE"),
                              ({"N° compte": "4081"}, "N3_ACCOUNT_INVALID"),
                              ({"N° compte": "601"}, "N3_ACCOUNT_INVALID"),
                              ({"Analytique": "A!"}, "N4_ANALYTIC_INVALID"),
                              ({"Taux TVA (%)": None}, "N5_VAT_MISSING"),
                              ({"Taux TVA (%)": 150}, "N5_VAT_INVALID")]:
            with self.subTest(code=code):
                result = validate_fnp(pd.DataFrame([base(**changes)]), CLOSE)
                self.assertTrue(result.has_blocking)
                self.assertIn(code, {p["code"] for p in result.problems})
                self.assertEqual(result.statuses.iloc[0], "invalide")

    def test_zero_lines_downgrade_account_analytic_rate_to_warnings(self):
        result = validate_fnp(pd.DataFrame([base(**{"Montant HT": 0, "N° compte": "4081",
                                                    "Analytique": "", "Taux TVA (%)": None})]), CLOSE)
        self.assertFalse(result.has_blocking)
        self.assertEqual(result.statuses.iloc[0], "sans_fnp")
        self.assertTrue(all(p["severity"] == "avertissement" or p["severity"] == "info" for p in result.problems))

    def test_vat_zero_unusual_forced_and_expression_rules(self):
        zero = validate_fnp(pd.DataFrame([base(**{"Taux TVA (%)": 0})]), CLOSE)
        self.assertIn("N6_VAT_ZERO", {p["code"] for p in zero.problems})
        unusual = validate_fnp(pd.DataFrame([base(**{"Taux TVA (%)": 7})]), CLOSE)
        self.assertIn("N5_VAT_UNUSUAL", {p["code"] for p in unusual.problems})
        for changes, expected in [({"TVA forcée": 6000, "Montant HT": 5625, "Note": ""}, "N7_FORCED_VAT_RANGE"),
                                  ({"TVA forcée": 100, "Note": ""}, "N7_FORCED_VAT_NOTE_MISSING"),
                                  ({"TVA forcée": -1, "Note": "x"}, "N7_FORCED_VAT_RANGE"),
                                  ({"Calcul HT": "10+"}, "N8_CALCULATION_INVALID"),
                                  ({"Calcul HT": "__import__('os')"}, "N8_CALCULATION_INVALID")]:
            with self.subTest(expected=expected):
                result = validate_fnp(pd.DataFrame([base(**changes)]), CLOSE)
                self.assertIn(expected, {p["code"] for p in result.problems})
                self.assertTrue(result.has_blocking)
        valid_forced = validate_fnp(pd.DataFrame([base(**{"TVA forcée": 0, "Note": "Exonération"})]), CLOSE)
        self.assertFalse(valid_forced.has_blocking)
        self.assertEqual(valid_forced.statuses.iloc[0], "valide_avertissement")

    def test_duplicates_description_amounts_controls_and_empty_rows(self):
        duplicate = pd.DataFrame([base(Description="TUXEO  AMA"), base(Description="TUXEO AMA")])
        result = validate_fnp(duplicate, CLOSE)
        self.assertIn("N9_DUPLICATE", {p["code"] for p in result.problems})
        different = pd.DataFrame([base(Description="Même", **{"Montant HT": 100}),
                                  base(Description="Même", **{"Montant HT": 200})])
        result = validate_fnp(different, CLOSE)
        self.assertEqual(sum(p["code"] == "N10_DESCRIPTION_AMOUNTS" for p in result.problems), 2)
        self.assertTrue(all(s == "valide_avertissement" for s in result.statuses))
        control = base(**{"Montant HT fichier": 999})
        result = validate_fnp(pd.DataFrame([control]), CLOSE)
        self.assertIn("N12_CONTROL_MISMATCH", {p["code"] for p in result.problems})
        empty = validate_fnp(pd.DataFrame([base(), {k: None for k in base()}]), CLOSE)
        self.assertEqual(empty.statuses.iloc[1], "vide")


if __name__ == "__main__":
    unittest.main()
