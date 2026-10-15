import unittest
from decimal import Decimal

from opencell.cutoff.expression import ExpressionError, is_pure_arithmetic, safe_eval
from opencell.cutoff.parsing import VatRate, format_vat_rate, parse_vat_rate
from opencell.cutoff.schema import FNP_ALL_COLUMNS, FnpConfig, empty_fnp_frame


class FnpSocleTests(unittest.TestCase):
    def test_schema_and_configuration(self):
        frame = empty_fnp_frame()
        self.assertEqual(tuple(frame.columns), FNP_ALL_COLUMNS)
        self.assertEqual(str(frame["N° compte"].dtype), "string")
        self.assertEqual(str(frame["Calcul HT"].dtype), "string")
        self.assertEqual(str(frame["Ligne fichier"].dtype), "Int64")
        self.assertEqual(FnpConfig().debit_column, "Débit")
        self.assertTrue(FnpConfig().force_vat)

    def test_vat_rates_are_percentages(self):
        cases = ((0.2, Decimal("20")), (20, Decimal("20")),
                 ("20 %", Decimal("20")), ("20,0 %", Decimal("20.0")),
                 ("5,5", Decimal("5.5")), (0, Decimal("0")), (1, Decimal("100")))
        for raw, expected in cases:
            result = parse_vat_rate(raw)
            self.assertIsInstance(result, VatRate)
            self.assertEqual(result.kind, "taux")
            self.assertEqual(result.pourcentage, expected)
        self.assertEqual(parse_vat_rate("").kind, "vide")
        self.assertEqual(parse_vat_rate("abc").kind, "invalide")
        self.assertEqual(parse_vat_rate(-1).kind, "invalide")
        self.assertEqual(parse_vat_rate(150).kind, "invalide")
        self.assertEqual(format_vat_rate(parse_vat_rate("5,5")), "5,5 %")
        self.assertEqual(format_vat_rate(parse_vat_rate(20)), "20 %")

    def test_safe_arithmetic(self):
        self.assertEqual(safe_eval("15000/12*8"), Decimal("1000") * 10)
        expected = Decimal("130000") * Decimal("0.5") * Decimal("8") / Decimal("12")
        self.assertEqual(safe_eval("(130000*0.5)*8/12"), expected)
        self.assertEqual(safe_eval("100+210+661"), Decimal("971"))
        self.assertEqual(safe_eval("=21*260"), Decimal("5460"))
        self.assertEqual(safe_eval("1 000,50*2"), Decimal("2001.00"))
        self.assertEqual(safe_eval("15000/12*MOIS", {"MOIS": 8}), Decimal("10000"))
        self.assertEqual(safe_eval("15000/12*MOIS", {"MOIS": 9}), Decimal("11250"))
        self.assertEqual(safe_eval("-(2+3)"), Decimal("-5"))

    def test_safe_arithmetic_rejects_unsafe_inputs(self):
        invalid = ("1/0", "10+", "", "__import__('os')", "abs(-1)",
                   "2**10", "A1+B2", "'x'", "(lambda: 1)()", "1;2",
                   "10**13", "9" * 201)
        for text in invalid:
            with self.subTest(text=text):
                with self.assertRaises(ExpressionError):
                    safe_eval(text)
        self.assertTrue(is_pure_arithmetic("15000/12*8"))
        self.assertFalse(is_pure_arithmetic("15000/12*MOIS"))
        self.assertFalse(is_pure_arithmetic("A1+2"))


if __name__ == "__main__":
    unittest.main()
