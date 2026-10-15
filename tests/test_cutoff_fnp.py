"""Recette du calcul FNP : montants explicites, isolation et édition."""
import unittest
from datetime import date
from decimal import Decimal as D

import pandas as pd
from pandas.testing import assert_frame_equal

from opencell.cutoff.fnp import (apply_fnp, compute_row, compute_totals,
                                resolve_ht, resolve_ht_priority, vat_rate_fraction)
from opencell.cutoff.schema import FnpConfig, empty_fnp_frame

CLOSE = date(2026, 8, 31)


def row(**values):
    return {"Montant HT": "100", "Taux TVA (%)": 20, **values}


class FnpCalculationTests(unittest.TestCase):
    def test_eight_reference_examples(self):
        # Expressions du guide ; aucune identité réelle nécessaire aux tests.
        cases = [("15000/12*8", 20, None, "10000", "2000", "12000"),
                 ("(130000*0.5)*8/12", 20, None, "43333.33", "8666.67", "52000"),
                 ("(40000*0.5)*8/12", 20, None, "13333.33", "2666.67", "16000"),
                 ("13500/12*5", 20, 0, "5625", "0", "5625"),
                 ("21*260", 0, None, "5460", "0", "5460"),
                 ("100+210+661", 0, None, "971", "0", "971"),
                 ("15066.67", 20, None, "15066.67", "3013.33", "18080"),
                 ("504", 20, None, "504", "100.80", "604.80")]
        for expression, rate, forced, ht, vat, ttc in cases:
            with self.subTest(expression=expression):
                result = compute_row(row(**{"Calcul HT": expression, "Taux TVA (%)": rate,
                                            "TVA forcée": forced}), CLOSE)
                self.assertEqual((result["ht"], result["tva"], result["ttc"]), tuple(map(D, (ht, vat, ttc))))
                self.assertEqual(result["ttc"] - result["ht"], result["tva"])
                self.assertIsNone(result["erreur_calcul"])

    def test_reference_24_rows(self):
        expressions = ["0", "15000/12*8", "130000*0.5*8/12", "69000*0.5*8/12",
                      "69000*0.5*8/12", "40000*0.5*8/12", "40000*0.5*8/12", "9000/12*8",
                      "0", "0", "13500/12*5", "0", "0", "3600", "21*260", "0", "0",
                      "15066.67", "0", "504", "100+210+661", "0", "1297.86", "111"]
        zero_rate = {8, 12, 13, 14, 18, 20, 21, 22, 23}
        frame = pd.DataFrame([row(**{"Calcul HT": value, "Taux TVA (%)": 0 if i in zero_rate else 20,
                                    "TVA forcée": 0 if i == 10 else None}) for i, value in enumerate(expressions)])
        result = apply_fnp(frame, CLOSE)
        self.assertEqual(compute_totals(result), dict(total_ht=D("164635.52"), total_tva=D("29514.14"),
                                                    total_ttc=D("194149.66"), coherent=True))
        self.assertEqual(sum(result["Montant HT"] == 0), 9)
        self.assertEqual(compute_totals(apply_fnp(frame, CLOSE, {"force_vat": False}))["total_tva"], D("30639.14"))

    def test_half_up_and_normalized_percentage(self):
        self.assertEqual(resolve_ht(row(**{"Montant HT": "10,005"}), CLOSE), (D("10.01"), None))
        result = compute_row(row(**{"Montant HT": "12.50", "Taux TVA (%)": D("5.5")}), CLOSE)
        self.assertEqual(result["tva"], D("0.69"))
        self.assertEqual(vat_rate_fraction({"Taux TVA (%)": D("0.5")}), D("0.005"))

    def test_month_and_disabled_expression(self):
        source = row(**{"Calcul HT": "15000/12*MOIS"})
        self.assertEqual(resolve_ht(source, CLOSE)[0], D("10000"))
        self.assertEqual(resolve_ht(source, date(2026, 9, 30))[0], D("11250"))
        self.assertEqual(resolve_ht(source, CLOSE, FnpConfig(calculate_ht=False))[0], D("100"))
        self.assertIsNotNone(resolve_ht(source, None)[1])

    def test_forced_zero_and_disabled_forcing(self):
        source = row(**{"Montant HT": "5625", "TVA forcée": 0})
        self.assertEqual(compute_row(source, CLOSE)["tva"], D("0"))
        self.assertEqual(compute_row(source, CLOSE, FnpConfig(force_vat=False))["tva"], D("1125"))

    def test_missing_zero_and_invalid_values(self):
        for value in (None, pd.NA, float("nan"), ""):
            with self.subTest(value=value):
                result = compute_row(row(**{"Taux TVA (%)": value}), CLOSE)
                self.assertTrue(all(result[k] is None for k in ("ht", "tva", "tva_calculee", "ttc")))
                self.assertEqual(resolve_ht(row(**{"Calcul HT": value}), CLOSE)[0], D("100"))
        self.assertEqual(compute_row(row(**{"Montant HT": 0}), CLOSE)["ttc"], D("0.00"))
        for field, value in (("Calcul HT", "10+"), ("Calcul HT", "__import__('os')"),
                             ("Montant HT", "abc"), ("Taux TVA (%)", 150), ("TVA forcée", "abc")):
            result = compute_row(row(**{field: value}), CLOSE)
            self.assertIsNone(result["ttc"])
            self.assertTrue(result["erreur_calcul"])

    def test_apply_preserves_input_custom_columns_and_idempotence(self):
        source = pd.DataFrame([row(**{"Calcul HT": "20*3", "Commentaire": "Gardé"})], index=[12])
        snapshot = source.copy(deep=True)
        result = apply_fnp(source, CLOSE)
        assert_frame_equal(source, snapshot)
        self.assertEqual(result.loc[12, "Commentaire"], "Gardé")
        assert_frame_equal(apply_fnp(result, CLOSE), result)
        self.assertIsInstance(result.loc[12, "TTC"], D)
        source.loc[12, "Calcul HT"] = "10+"
        result = apply_fnp(source, CLOSE)
        self.assertIsNone(result.loc[12, "Montant HT"])
        self.assertTrue(result.attrs["fnp_calculation_errors"][0])

    def test_edit_priority_index_alignment_new_rows_and_idempotence(self):
        original = pd.DataFrame([row(**{"Calcul HT": "10*10"}) for _ in range(3)], index=[7, 4, 2])
        edited = original.copy(deep=True)
        edited.loc[7, "Montant HT"] = "200"
        edited.loc[4, "Calcul HT"] = "300"
        edited.loc[4, "Montant HT"] = "400"
        edited.loc[2, "Montant HT"] = D("100")
        edited.loc[9] = row(**{"Calcul HT": "500"})
        result = resolve_ht_priority(original, edited.loc[[9, 2, 4, 7]])
        self.assertEqual(result.loc[7, "Calcul HT"], "")
        self.assertEqual(result.loc[4, "Calcul HT"], "300")
        self.assertEqual(result.loc[9, "Calcul HT"], "500")
        self.assertEqual(result.loc[2, "Calcul HT"], "10*10")
        self.assertEqual(apply_fnp(result, CLOSE).loc[4, "Montant HT"], D("300"))
        assert_frame_equal(resolve_ht_priority(original, result), result)
        self.assertEqual(edited.loc[7, "Calcul HT"], "10*10")

    def test_totals_empty_incomplete_and_invalid(self):
        self.assertEqual(compute_totals(apply_fnp(empty_fnp_frame(), CLOSE)),
                         dict(total_ht=D("0"), total_tva=D("0"), total_ttc=D("0"), coherent=True))
        result = apply_fnp(pd.DataFrame([row(), row(**{"Taux TVA (%)": None})]), CLOSE)
        self.assertFalse(compute_totals(result)["coherent"])
        with self.assertRaises(ValueError):
            compute_totals(pd.DataFrame([{"Montant HT": "abc"}]))


if __name__ == "__main__":
    unittest.main()
