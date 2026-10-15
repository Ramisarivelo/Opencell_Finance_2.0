import unittest
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

from datetime import date

from opencell.cutoff.closing import (closing_date_from_month, format_closing,
                                     historical_closing_months, parse_closing_month,
                                     rolling_closing_months)
from opencell.cutoff.referentiel import load_vat_referential, normalize_client, vat_rate_for
from opencell.cutoff.schema import (FAE_COLUMNS, AAE_ALL_COLUMNS, CCA_ALL_COLUMNS,
                                    empty_aae_frame, empty_cca_frame, empty_fae_frame,
                                    normalize_custom_column_name, normalize_custom_columns)
from opencell.cutoff.parsing import (InvoiceDate, format_invoice_date,
                                     normalize_label, parse_invoice_date, parse_rate)
from opencell.cutoff.cca import apply_cca, compute_row as compute_cca_row, compute_totals as compute_cca_totals, period_days as cca_period_days, remaining_days
import pandas as pd


class CutoffSocleTests(unittest.TestCase):
    def test_closing_dates(self):
        self.assertEqual(closing_date_from_month(2026, 8), date(2026, 8, 31))
        self.assertEqual(closing_date_from_month(2028, 2), date(2028, 2, 29))
        self.assertEqual(closing_date_from_month(2026, 2), date(2026, 2, 28))
        self.assertEqual(format_closing(date(2026, 8, 31)), "31/08/2026")

    def test_parse_closing_formats(self):
        for value in ("08/2026", "2026-08", "2026-08-31", "31/08/2026"):
            self.assertEqual(parse_closing_month(value), (2026, 8))
        self.assertEqual(parse_closing_month(date(2026, 8, 1)), (2026, 8))
        with self.assertRaises(ValueError):
            parse_closing_month("2026/13")

    def test_closing_month_window_moves_with_calendar(self):
        months = rolling_closing_months(date(2026, 9, 30))
        self.assertEqual((months[0], months[-1]), ("2025-01", "2027-12"))
        self.assertIn("2024-12", historical_closing_months(date(2026, 9, 30)))
        self.assertNotIn("2025-01", historical_closing_months(date(2026, 9, 30)))

    def test_schema_and_empty_frame(self):
        frame = empty_fae_frame()
        self.assertEqual(tuple(frame.columns), FAE_COLUMNS)
        self.assertEqual(str(frame["Montant HT"].dtype), "Float64")
        self.assertEqual(str(frame["Date début"].dtype), "datetime64[ns]")
        self.assertEqual(normalize_custom_column_name("  Commentaire   client "), "Commentaire client")
        self.assertEqual(normalize_custom_columns(["Commentaire", "Référence"]), ["Commentaire", "Référence"])
        with self.assertRaises(ValueError): normalize_custom_column_name(" TVA ")
        with self.assertRaises(ValueError): normalize_custom_column_name("Commentaire", ["Commentaire"])

    def test_csv_referential_and_normalization(self):
        path = Path(__file__).resolve().parents[1] / "tests" / "cutoff" / "fixtures" / "clients_vat.csv"
        ref = load_vat_referential(path)
        self.assertEqual(vat_rate_for("DEMOCLIENTBB  ", ref), Decimal("0.20"))
        self.assertEqual(normalize_client("  DEMOCLIENTBB\u00a0"), "DEMOCLIENTBB")
        self.assertIsNone(vat_rate_for("Client inconnu", ref))

    def test_mapping_supports_non_subject_client(self):
        ref = load_vat_referential({"Client France": {"soumis_tva": "oui", "taux": "20%"},
                                    "Client Export": {"soumis_tva": "non", "taux": "0"}})
        self.assertEqual(ref["CLIENT FRANCE"], Decimal("0.20"))
        self.assertEqual(ref["CLIENT EXPORT"], Decimal("0.00"))

    def test_aae_schema_and_empty_frame(self):
        frame = empty_aae_frame()
        self.assertEqual(tuple(frame.columns), AAE_ALL_COLUMNS)
        self.assertEqual(str(frame["Date début"].dtype), "datetime64[ns]")
        self.assertEqual(str(frame["Ligne fichier"].dtype), "Int64")

    def test_aae_rate_formats_and_distinct_headers(self):
        for value in ("0,2", "0.2", "20", "20 %", "20,00 %"):
            self.assertEqual(parse_rate(value), Decimal("0.2"))
        self.assertIsNone(parse_rate(""))
        with self.assertRaises(ValueError):
            parse_rate("abc")
        self.assertNotEqual(normalize_label("TVA %"), normalize_label("TVA"))
        self.assertEqual(normalize_label("N° compte"), "n compte")
        self.assertEqual(normalize_label("nº compte"), "n compte")
        self.assertEqual(normalize_label("no. compte"), "n compte")

    def test_aae_referential_starter_clients(self):
        path = Path(__file__).resolve().parents[1] / "tests" / "cutoff" / "fixtures" / "clients_vat.csv"
        ref = load_vat_referential(path)
        self.assertEqual(ref["DEMOCLIENTAZ"], Decimal("0.20"))
        self.assertEqual(ref["CLIENT DEMO"], Decimal("0.20"))

    def test_cca_schema_and_empty_frame(self):
        frame = empty_cca_frame()
        self.assertEqual(tuple(frame.columns), CCA_ALL_COLUMNS)
        self.assertEqual(str(frame["Date facture"].dtype), "string")
        self.assertEqual(str(frame["N° compte"].dtype), "string")
        self.assertEqual(str(frame["Date début"].dtype), "datetime64[ns]")
        self.assertEqual(str(frame["Ligne fichier"].dtype), "Int64")
        self.assertEqual(len(frame), 0)
        with self.assertRaises(ValueError): normalize_custom_column_name(" CCA ")

    def test_cca_invoice_date_formats_and_fnp(self):
        cases = [("31/08/2026", "date", "31/08/2026"),
                 ("31/08/26", "date", "31/08/2026"),
                 ("2026-08-31", "date", "31/08/2026"),
                 (" fnp ", "fnp", "FNP"),
                 ("", "vide", ""), (None, "vide", "")]
        for raw, kind, rendered in cases:
            parsed = parse_invoice_date(raw)
            self.assertIsInstance(parsed, InvoiceDate)
            self.assertEqual(parsed.kind, kind)
            self.assertEqual(format_invoice_date(parsed), rendered)
        self.assertEqual(parse_invoice_date(datetime(2026, 8, 31, 10, 33)).date, date(2026, 8, 31))
        self.assertEqual(parse_invoice_date(46265).date, date(2026, 8, 31))
        self.assertEqual(parse_invoice_date("n/a").kind, "invalide")

    def test_cca_calculations_reference_and_future_period(self):
        close = date(2026, 8, 31)
        row = {"Montant HT": "1128,59", "Date début": date(2026, 1, 1), "Date fin": date(2026, 12, 31)}
        result = compute_cca_row(row, close)
        self.assertEqual(result["jours_periode"], 365)
        self.assertEqual(result["jours_restants"], 122)
        self.assertEqual(result["cca"], Decimal("377.23"))
        self.assertEqual(result["charge"], Decimal("751.36"))
        future = {"Montant HT": "7348,32", "Date début": date(2026, 10, 1), "Date fin": date(2026, 12, 31)}
        result = compute_cca_row(future, close)
        self.assertEqual((result["jours_periode"], result["jours_restants"]), (92, 92))
        self.assertEqual(result["cca"], Decimal("7348.32"))
        self.assertEqual(result["charge"], Decimal("0.00"))

    def test_cca_boundary_leap_year_and_forcing(self):
        close = date(2026, 8, 31)
        self.assertEqual(cca_period_days(date(2028, 1, 1), date(2028, 12, 31)), 366)
        self.assertEqual(remaining_days(date(2026, 8, 31), date(2026, 8, 31), close), 0)
        self.assertEqual(remaining_days(date(2026, 9, 1), date(2026, 9, 1), close), 1)
        row = {"Montant HT": "22313,25", "Date début": date(2026, 2, 1), "Date fin": date(2026, 2, 28), "CCA forcé": "10000"}
        self.assertEqual(compute_cca_row(row, close)["cca"], Decimal("10000.00"))
        self.assertEqual(compute_cca_row(row, close, {"force_enabled": False})["cca"], Decimal("0.00"))

    def test_cca_frame_totals_and_idempotence(self):
        close = date(2026, 8, 31)
        frame = pd.DataFrame([
            {"Montant HT": "123965,85", "Date début": date(2026, 1, 1), "Date fin": date(2026, 12, 31)},
        ])
        calculated = apply_cca(frame, close)
        self.assertEqual(calculated.loc[0, "CCA"] + calculated.loc[0, "Charge de l'exercice"], Decimal("123965.85"))
        self.assertEqual(apply_cca(calculated, close).loc[0, "CCA"], calculated.loc[0, "CCA"])
        totals = compute_cca_totals(calculated)
        self.assertTrue(totals["coherent"])
        incomplete = apply_cca(pd.DataFrame([{"Montant HT": "100,00", "Date début": None, "Date fin": date(2026, 12, 31)}]), close)
        self.assertIsNone(incomplete.loc[0, "CCA"])


if __name__ == "__main__":
    unittest.main()
