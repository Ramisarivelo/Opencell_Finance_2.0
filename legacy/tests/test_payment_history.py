"""Import manuel de l'historique de paiement (alternative hors ligne à Power BI)."""
from datetime import date, datetime
from io import BytesIO
from pathlib import Path
import sys
import unittest

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from opencell.billing.payment_history import parse_day, read_payment_history

TODAY = date(2026, 9, 24)


def workbook(rows, header=("End customer", "Invoice date", "Date paid", "Amount")):
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.append(header)
    for row in rows:
        sheet.append(row)
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()


class ParseDayTests(unittest.TestCase):
    def test_accepted_formats(self):
        self.assertEqual(parse_day(44105), date(2020, 10, 1))  # numéro de série Excel
        self.assertEqual(parse_day(44105.0), date(2020, 10, 1))
        self.assertEqual(parse_day("44105"), date(2020, 10, 1))
        self.assertEqual(parse_day(datetime(2026, 1, 5, 0, 0)), date(2026, 1, 5))
        self.assertEqual(parse_day("2026-01-05"), date(2026, 1, 5))
        self.assertEqual(parse_day("05/01/2026"), date(2026, 1, 5))

    def test_ambiguous_values_are_not_guessed(self):
        for value in (None, "", 12, 20260105, True, "janvier", "2026/01/05"):
            self.assertIsNone(parse_day(value), value)


class ReadPaymentHistoryTests(unittest.TestCase):
    def test_same_rule_as_power_bi_query(self):
        content = workbook([
            ("Client A", 46000, 46030, 1),   # 30 jours
            ("client a ", 46000, 46041, 1),  # 41 jours, même client normalisé
            ("Client B", 46000, 46010, 1),   # 10 jours
            ("Client B", 46000, None, 1),    # non payée : ignorée
            ("Client B", 46000, 46000, 1),   # payée le jour même : ignorée
            ("Client B", 46000, 46500, 1),   # paiement futur (après TODAY) : ignoré
            (None, None, None, None),
        ])
        result = read_payment_history(content, "export.xlsx", today=TODAY)
        self.assertEqual(result["lookup"], {"client a": 36, "client b": 10})  # 35,5 arrondi à 36
        self.assertEqual(result["global_days"], 27)  # (30 + 41 + 10) / 3 = 27
        self.assertEqual(result["observations"], 3)
        self.assertEqual(result["customers"], 2)
        self.assertEqual(result["status"], "import")

    def test_csv_with_french_headers_and_iso_dates(self):
        content = "Client;Date de facture;Date de paiement\nClient A;2026-01-01;2026-01-31\n".encode("utf-8-sig")
        result = read_payment_history(content, "paiements.csv", today=TODAY)
        self.assertEqual(result["lookup"], {"client a": 30})

    def test_unreadable_dates_are_counted_not_guessed(self):
        content = workbook([("Client A", 46000, 46030, 1), ("Client A", "hier", 46030, 1)])
        result = read_payment_history(content, "export.xlsx", today=TODAY)
        self.assertEqual(result["observations"], 1)
        self.assertEqual(result["unreadable_rows"], 1)

    def test_missing_columns_are_named(self):
        content = workbook([("Client A", 46000)], header=("End customer", "Invoice date"))
        with self.assertRaisesRegex(ValueError, "Date paid"):
            read_payment_history(content, "export.xlsx", today=TODAY)

    def test_no_paid_invoice_and_bad_formats_fail(self):
        with self.assertRaisesRegex(ValueError, "aucune facture payée"):
            read_payment_history(workbook([("Client A", 46000, None, 1)]), "export.xlsx", today=TODAY)
        with self.assertRaisesRegex(ValueError, "format attendu"):
            read_payment_history(b"abc", "export.txt")
        with self.assertRaisesRegex(ValueError, "illisible"):
            read_payment_history(b"broken", "export.xlsx")


if __name__ == "__main__":
    unittest.main()
