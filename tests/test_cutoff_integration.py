import unittest
from io import BytesIO
from pathlib import Path
from decimal import Decimal

import openpyxl
import pandas as pd

from opencell.cutoff.closing import closing_date_from_month, parse_closing_month
from opencell.cutoff.fae import apply_computations, compute_row, compute_totals
from opencell.cutoff.journal import build_fae_journal, check_balance
from opencell.cutoff.referentiel import load_vat_referential, normalize_client
from opencell.cutoff.validation import validate_fae
from opencell.export.excel import export_fae

ROOT = Path(__file__).resolve().parents[1]


class CutoffIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = load_vat_referential(ROOT / "tests/cutoff/fixtures/clients_vat.csv")
        cls.raw = pd.read_csv(ROOT / "tests/cutoff/fixtures/fae_aout_2026.csv", sep=";", encoding="utf-8-sig")

    def test_end_to_end_reference_pipeline_and_export(self):
        rows = apply_computations(self.raw, self.ref)
        validation = validate_fae(rows, "31/08/2026", self.ref)
        journal = build_fae_journal(rows, "31/08/2026", validation)
        content = export_fae(rows, journal)
        workbook = openpyxl.load_workbook(BytesIO(content), data_only=False)
        try:
            self.assertEqual(validation.statuses.value_counts().to_dict(), {"valide_avertissement": 18})
            self.assertEqual(len(validation.warnings), 25)
            self.assertEqual(len(journal), 54)
            self.assertEqual(check_balance(journal)["ecart"], Decimal("0.00"))
            self.assertEqual(workbook.sheetnames, ["FAE_Input", "FAE_Ecriture"])
            self.assertEqual(workbook["FAE_Input"]["C20"].value, 157957.0)
            self.assertEqual(workbook["FAE_Input"]["F20"].value, 31591.4)
            self.assertEqual(workbook["FAE_Input"]["G20"].value, 189548.4)
        finally:
            workbook.close()

    def test_closing_august_and_september_piece(self):
        self.assertEqual(parse_closing_month("2026-08"), (2026, 8))
        self.assertEqual(closing_date_from_month(2026, 8).isoformat(), "2026-08-31")
        rows = apply_computations(self.raw.iloc[[0]], self.ref)
        rows.loc[rows.index[0], "Date facturation anticipée"] = "15/10/2026"
        validation = validate_fae(rows, "30/09/2026", self.ref)
        journal = build_fae_journal(rows, "30/09/2026", validation)
        self.assertEqual(set(journal["Libellé de pièce"]), {"FAE 9"})

    def test_exclusion_and_future_invoice_date(self):
        rows = apply_computations(self.raw.iloc[[0]].copy(), self.ref)
        rows.loc[rows.index[0], "Date facturation anticipée"] = "15/08/2026"
        excluded = validate_fae(rows, "31/08/2026", self.ref)
        self.assertEqual(excluded.statuses.iloc[0], "exclue")
        self.assertEqual(len(build_fae_journal(rows, "31/08/2026", excluded)), 0)
        rows.loc[rows.index[0], "Date facturation anticipée"] = "15/09/2026"
        future = validate_fae(rows, "31/08/2026", self.ref)
        self.assertEqual(future.statuses.iloc[0], "valide_avertissement")

    def test_vat_subject_non_subject_and_ttc(self):
        self.assertEqual(compute_row({"Client": "DEMOCLIENTAD", "Montant HT": 1000}, self.ref)["TVA"], Decimal("200.00"))
        non_subject = {"CLIENT EXPORT": Decimal("0.00")}
        result = compute_row({"Client": "Client Export", "Montant HT": 1000}, non_subject)
        self.assertEqual(result["TVA"], Decimal("0.00"))
        self.assertEqual(result["TTC"], Decimal("1000.00"))

    def test_dynamic_add_remove_row_and_totals(self):
        rows = apply_computations(self.raw.iloc[[0]].copy(), self.ref)
        initial = compute_totals(rows)["total_ht"]
        added = pd.concat([rows, rows.iloc[[0]].copy()], ignore_index=True)
        added.loc[1, "Montant HT"] = 1000
        added = apply_computations(added, self.ref)
        self.assertEqual(compute_totals(added)["total_ht"], initial + Decimal("1000.00"))
        removed = added.drop(index=1).reset_index(drop=True)
        self.assertEqual(compute_totals(removed)["total_ht"], initial)

    def test_custom_column_and_duplicate_rules(self):
        rows = self.raw.iloc[[0]].copy()
        rows["Commentaire"] = "note"
        computed = apply_computations(rows, self.ref)
        self.assertIn("Commentaire", computed.columns)
        exact = pd.concat([computed, computed], ignore_index=True)
        duplicate = validate_fae(exact, "31/08/2026", self.ref)
        self.assertEqual(duplicate.statuses.tolist(), ["valide_avertissement", "invalide"])
        quasi = computed.copy()
        quasi.loc[quasi.index[0], "Libellé facture"] = "Autre facture"
        quasi_result = validate_fae(pd.concat([computed, quasi], ignore_index=True), "31/08/2026", self.ref)
        self.assertNotIn("V12_DUPLICATE", {p["code"] for p in quasi_result.errors})

    def test_invalid_amount_and_date_are_blocking(self):
        row = self.raw.iloc[[0]].copy()
        row["Montant HT"] = "abc"
        invalid_amount = validate_fae(row, "31/08/2026", self.ref)
        self.assertIn("V3_AMOUNT_INVALID", {p["code"] for p in invalid_amount.errors})
        row = self.raw.iloc[[0]].copy()
        row["Date facturation anticipée"] = "date invalide"
        invalid_date = validate_fae(row, "31/08/2026", self.ref)
        self.assertIn("V8_DATE_INVALID", {p["code"] for p in invalid_date.errors})

    def test_worldline_normalization_and_half_up_rounding(self):
        self.assertEqual(normalize_client(" DEMOCLIENTBB  "), "DEMOCLIENTBB")
        self.assertEqual(compute_row({"Client": "DEMOCLIENTAD", "Montant HT": "0,05", "TVA %": "10%"}, self.ref)["TVA"], Decimal("0.01"))


if __name__ == "__main__":
    unittest.main()
