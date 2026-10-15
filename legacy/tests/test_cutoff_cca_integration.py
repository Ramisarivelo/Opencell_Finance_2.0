import unittest
from datetime import date
from decimal import Decimal
from io import BytesIO
from pathlib import Path

import pandas as pd
from openpyxl import load_workbook

from opencell.cutoff.cca import apply_cca, compute_row, compute_totals
from opencell.cutoff.cca_import import CCA_SPEC, to_cca_frame
from opencell.cutoff.cca_journal import build_cca_journal, check_balance
from opencell.cutoff.cca_validation import validate_cca
from opencell.cutoff.detection import detect
from opencell.export.excel import export_cca


CLOSE = date(2026, 8, 31)


def base_row(**changes):
    value = {
        "Date facture": date(2026, 4, 1), "Fournisseur": "FOURNISSEUR",
        "Date début": date(2026, 1, 1), "Date fin": date(2026, 12, 31),
        "N° compte": "6168", "Montant HT": Decimal("100.00"), "Analytique": "GAXXX",
        "Note": "", "Source": "Manuel",
    }
    value.update(changes)
    return value


class CcaIntegrationTests(unittest.TestCase):
    def test_closing_month_changes_piece_and_recalculates(self):
        frame = apply_cca(pd.DataFrame([base_row()]), CLOSE)
        september = apply_cca(frame, date(2026, 9, 30))
        validation = validate_cca(september, date(2026, 9, 30))
        journal = build_cca_journal(september, date(2026, 9, 30), validation)
        self.assertEqual(journal.iloc[0]["Date"], date(2026, 9, 30))
        self.assertEqual(journal.iloc[0]["Libellé de pièce"], "CCA 9")
        self.assertEqual(journal.iloc[0]["Crédit"], Decimal("25.21"))

    def test_prorata_period_variants(self):
        current = compute_row(base_row(), CLOSE)
        future = compute_row(base_row(**{"Date début": date(2026, 9, 1), "Date fin": date(2026, 9, 30)}), CLOSE)
        finished = compute_row(base_row(**{"Date début": date(2026, 1, 1), "Date fin": date(2026, 1, 31)}), CLOSE)
        one_day = compute_row(base_row(**{"Date début": date(2026, 9, 1), "Date fin": date(2026, 9, 1)}), CLOSE)
        leap = compute_row(base_row(**{"Date début": date(2024, 2, 1), "Date fin": date(2024, 2, 29)}), date(2024, 1, 31))
        five_years = compute_row(base_row(**{"Date début": date(2026, 1, 1), "Date fin": date(2030, 12, 31)}), CLOSE)
        self.assertEqual(current["jours_restants"], 122)
        self.assertEqual(future["jours_restants"], 30)
        self.assertEqual(finished["cca"], Decimal("0.00"))
        self.assertEqual(one_day["prorata"], Decimal("1.0000"))
        self.assertEqual(leap["jours_periode"], 29)
        self.assertGreater(five_years["jours_periode"], 1800)

    def test_total_identity_on_one_hundred_rows(self):
        frame = apply_cca(pd.DataFrame([base_row(Fournisseur=f"F{i}", **{"Montant HT": Decimal("10.01")}) for i in range(100)]), CLOSE)
        totals = compute_totals(frame)
        self.assertEqual(totals["total_ht"], Decimal("1001.00"))
        self.assertTrue(totals["coherent"])
        validation = validate_cca(frame, CLOSE)
        journal = build_cca_journal(frame, CLOSE, validation)
        self.assertEqual(len(journal), 200)
        self.assertTrue(check_balance(journal)["equilibre"])

    def test_date_and_account_validation_matrix(self):
        cases = [(date(2026, 4, 1), None), ("FNP", None), (None, "K10_INVOICE_MISSING"),
                 (date(1907, 6, 23), None), (date(2026, 9, 1), None), ("illisible", "K10_INVOICE_INVALID")]
        for invoice, expected_error in cases:
            result = validate_cca(pd.DataFrame([base_row(**{"Date facture": invoice})]), CLOSE)
            codes = {problem["code"] for problem in result.problems}
            if expected_error:
                self.assertIn(expected_error, codes)
        for account, valid in (("6168", True), ("486", False), ("411000", False), ("6", False)):
            result = validate_cca(pd.DataFrame([base_row(**{"N° compte": account})]), CLOSE)
            self.assertEqual(result.has_blocking, not valid)

    def test_forcing_and_zero_cca_options(self):
        too_high = validate_cca(pd.DataFrame([base_row(**{"CCA forcé": "101"})]), CLOSE)
        self.assertIn("K11_FORCE_RANGE", {item["code"] for item in too_high.errors})
        justified = apply_cca(pd.DataFrame([base_row(**{"CCA forcé": "10", "Note": "Validé"})]), CLOSE)
        self.assertEqual(justified.iloc[0]["CCA"], Decimal("10.00"))
        finished = apply_cca(pd.DataFrame([base_row(**{"Date début": date(2026, 1, 1), "Date fin": date(2026, 1, 31)})]), CLOSE)
        validation = validate_cca(finished, CLOSE)
        self.assertEqual(len(build_cca_journal(finished, CLOSE, validation)), 0)
        self.assertEqual(len(build_cca_journal(finished, CLOSE, validation, {"ignore_zero_cca": False})), 2)

    def test_end_to_end_reference_file_to_export_and_reopen(self):
        path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx")
        if not path.exists():
            self.skipTest("Classeur de référence non présent")
        detected = detect(path.read_bytes(), path.name, CCA_SPEC)
        frame = apply_cca(to_cca_frame(detected), CLOSE)
        validation = validate_cca(frame, CLOSE)
        journal = build_cca_journal(frame, CLOSE, validation)
        content = export_cca(frame, journal, sheets="both", report={"Fichier": path.name})
        workbook = load_workbook(BytesIO(content), data_only=False)
        try:
            self.assertEqual(workbook.sheetnames, ["CCA_Input", "CCA_Ecriture", "CCA_Import_Rapport"])
            self.assertEqual(workbook["CCA_Input"].max_row, 27)
            self.assertEqual(workbook["CCA_Ecriture"].max_row, 47)
        finally:
            workbook.close()


if __name__ == "__main__":
    unittest.main()
