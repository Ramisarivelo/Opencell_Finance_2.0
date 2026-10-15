import unittest
from datetime import date, datetime
from decimal import Decimal

from opencell.cutoff.parsing import clean_text, normalize_label, parse_amount, parse_date


class CutoffParsingTests(unittest.TestCase):
    def test_clean_text_handles_nbsp_and_spaces(self):
        self.assertEqual(clean_text("  A\u00a0  B\u202f C  "), "A B C")
        self.assertEqual(clean_text(None), "")

    def test_parse_amount_supported_formats(self):
        self.assertEqual(parse_amount("127 200,00"), Decimal("127200.00"))
        self.assertEqual(parse_amount("127\u00a0200,00 €"), Decimal("127200.00"))
        self.assertEqual(parse_amount("1.234,56"), Decimal("1234.56"))
        self.assertEqual(parse_amount("1,234.56"), Decimal("1234.56"))
        self.assertIsNone(parse_amount(""))

    def test_parse_amount_invalid_is_explicit(self):
        with self.assertRaisesRegex(ValueError, "Montant invalide"):
            parse_amount("pas un montant")

    def test_parse_date_supported_formats(self):
        expected = date(2026, 8, 31)
        self.assertEqual(parse_date(datetime(2026, 8, 31, 12, 0)), expected)
        self.assertEqual(parse_date(expected), expected)
        self.assertEqual(parse_date("31/08/2026"), expected)
        self.assertEqual(parse_date("31/08/26"), expected)
        self.assertEqual(parse_date("2026-08-31"), expected)
        self.assertEqual(parse_date(46265), date(2026, 8, 31))
        self.assertIsNone(parse_date(""))

    def test_parse_date_invalid_is_explicit(self):
        with self.assertRaisesRegex(ValueError, "Date invalide"):
            parse_date("08/31/2026")

    def test_normalize_label_removes_accents_and_punctuation(self):
        self.assertEqual(normalize_label("Date de début"), "date de debut")


if __name__ == "__main__":
    unittest.main()
