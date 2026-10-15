import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path
import pandas as pd
from opencell.cutoff.fae import apply_computations, compute_row, compute_totals, eligibility, round_money, to_decimal
from opencell.cutoff.referentiel import load_vat_referential

ROOT = Path(__file__).resolve().parents[1]

class FaeCalculationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = load_vat_referential(ROOT / "tests" / "cutoff" / "fixtures" / "clients_vat.csv")
        cls.frame = pd.read_csv(ROOT / "tests" / "cutoff" / "fixtures" / "fae_aout_2026.csv", sep=";", encoding="utf-8-sig")
        cls.frame = apply_computations(cls.frame, cls.ref)

    def test_reference_totals(self):
        totals = compute_totals(self.frame)
        self.assertEqual(totals, {"total_ht": Decimal("157957.00"), "total_tva": Decimal("31591.40"), "total_ttc": Decimal("189548.40")})

    def test_reference_rows(self):
        self.assertEqual(self.frame.iloc[0]["TVA"], Decimal("7400.00"))
        sopra = self.frame[self.frame["Montant HT"] == 5192].iloc[0]
        self.assertEqual(sopra["TVA"], Decimal("1038.40")); self.assertEqual(sopra["TTC"], Decimal("6230.40"))
        world = self.frame[self.frame["Client"].str.contains("DEMOCLIENTBB")].iloc[0]
        self.assertEqual(world["TVA"], Decimal("595.00")); self.assertEqual(world["TTC"], Decimal("3570.00"))

    def test_decimal_and_rounding(self):
        self.assertEqual(to_decimal("37 000,50"), Decimal("37000.50"))
        self.assertEqual(round_money(Decimal("0.005")), Decimal("0.01"))
        self.assertEqual(compute_row({"Client": "DEMOCLIENTAD", "Montant HT": 1000}, self.ref)["TVA"], Decimal("200.00"))
        self.assertEqual(compute_row({"Client": "DEMOCLIENTAD", "Montant HT": "0,05", "TVA %": "10%"}, self.ref)["TVA"], Decimal("0.01"))

    def test_missing_and_non_subject(self):
        row = compute_row({"Client": "Client export", "Montant HT": 100}, {"CLIENT EXPORT": Decimal("0.00")})
        self.assertEqual(row["TVA"], Decimal("0.00")); self.assertEqual(row["TTC"], Decimal("100.00"))
        unknown = compute_row({"Client": "Inconnu", "Montant HT": 100}, self.ref)
        self.assertEqual(unknown["TVA %"], Decimal("0.20"))
        self.assertEqual(unknown["TVA"], Decimal("20.00")); self.assertEqual(unknown["TTC"], Decimal("120.00"))

    def test_idempotent_and_custom_columns_preserved(self):
        source = self.frame.assign(Commentaire=["x"] * len(self.frame))
        once = apply_computations(source, self.ref); twice = apply_computations(once, self.ref)
        pd.testing.assert_frame_equal(once, twice); self.assertEqual(list(once["Commentaire"]), ["x"] * len(once))

    def test_eligibility(self):
        row = {"Date facturation anticipée": "15/09/2026"}
        self.assertEqual(eligibility(row, date(2026, 8, 31)), "eligible")
        self.assertEqual(eligibility({"Date facturation anticipée": "31/08/2026"}, date(2026, 8, 31)), "exclue")
        self.assertEqual(eligibility({"Date facturation anticipée": "30/08/2026"}, date(2026, 8, 31)), "exclue")
        self.assertEqual(eligibility({"Date facturation anticipée": "Non connu"}, date(2026, 8, 31)), "eligible_sans_date")

    def test_eligible_totals_and_dynamic_rows(self):
        frame = self.frame.copy(); frame["eligibility"] = ["eligible"] * len(frame)
        all_total = compute_totals(frame); eligible = compute_totals(frame, only_eligible=True)
        self.assertEqual(all_total, eligible)
        extra = frame.iloc[[0]].copy(); extra["Montant HT"] = 100; extra["TVA"] = Decimal("20.00"); extra["TTC"] = Decimal("120.00"); extra["eligibility"] = "exclue"
        expanded = pd.concat([frame, extra], ignore_index=True)
        self.assertEqual(compute_totals(expanded)["total_ht"], Decimal("158057.00"))
        self.assertEqual(compute_totals(expanded, only_eligible=True)["total_ht"], Decimal("157957.00"))

if __name__ == "__main__": unittest.main()


class ManualEntryTests(unittest.TestCase):
    def test_decimal_percent_and_french_percent_are_calculated(self):
        from opencell.cutoff.fae import compute_row
        for value in ("0.2", "0,2", "20 %"):
            row = compute_row({"Client": "X", "Montant HT": 100, "TVA %": value}, {})
            self.assertEqual(row["TVA %"], Decimal("0.2"))
            self.assertEqual(row["TVA"], Decimal("20.00"))
            self.assertEqual(row["TTC"], Decimal("120.00"))

    def test_account_suggestions_follow_allowed_revenue_accounts(self):
        from opencell.cutoff.schema import ALLOWED_REVENUE_ACCOUNTS
        self.assertIn("706", ALLOWED_REVENUE_ACCOUNTS)

