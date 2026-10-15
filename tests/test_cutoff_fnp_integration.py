"""Recette intégrée FNP : source -> import -> calcul -> validation -> export."""
import io
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

import pandas as pd
from openpyxl import Workbook, load_workbook

from opencell.cutoff.detection import detect
from opencell.cutoff.expression import safe_eval
from opencell.cutoff.fnp import apply_fnp, compute_totals, resolve_ht_priority
from opencell.cutoff.fnp_import import FNP_SPEC, to_fnp_frame
from opencell.cutoff.fnp_journal import build_fnp_journal, check_balance
from opencell.cutoff.fnp_validation import validate_fnp
from opencell.cutoff.schema import empty_fnp_frame
from opencell.cutoff.registry import ACTIONS
from opencell.export.excel import export_fnp
from opencell.ui.pages.cut_off_fnp import merge_fnp_frames


class FnpIntegrationTests(unittest.TestCase):
    close = date(2026, 8, 31)
    reference = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off (2).xlsx")

    def _reference_pipeline(self):
        if not self.reference.exists():
            self.skipTest("Classeur FNP de référence absent")
        detection = detect(self.reference.read_bytes(), self.reference.name, FNP_SPEC)
        imported = to_fnp_frame(detection)
        calculated = apply_fnp(imported, self.close)
        validation = validate_fnp(calculated, self.close)
        journal = build_fnp_journal(calculated, self.close, validation)
        return detection, imported, calculated, validation, journal

    def test_reference_end_to_end_and_reopen(self):
        detection, imported, calculated, validation, journal = self._reference_pipeline()
        self.assertEqual((detection.type_detecte, detection.header_row, len(imported), detection.total_row), ("fnp", 4, 24, 31))
        self.assertEqual(compute_totals(calculated), {
            "total_ht": Decimal("164635.52"), "total_tva": Decimal("29514.14"),
            "total_ttc": Decimal("194149.66"), "coherent": True,
        })
        self.assertFalse(validation.has_blocking)
        self.assertEqual(len(journal), 31)
        self.assertEqual(check_balance(journal)["ecart"], Decimal("0.00"))
        content = export_fnp(calculated, journal, sheets="both")
        workbook = load_workbook(io.BytesIO(content), data_only=False)
        self.assertEqual(workbook.sheetnames, ["FNP_Input", "FNP_Ecriture"])
        self.assertEqual(workbook["FNP_Input"]["I26"].value, 194149.66)
        self.assertEqual(workbook["FNP_Ecriture"]["F33"].value, 194149.66)
        workbook.close()

    def test_closing_change_and_ht_priority(self):
        row = pd.DataFrame([{
            "Description": "A", "N° compte": "62266", "Analytique": "RDEXP",
            "Calcul HT": "15000/12*MOIS", "Montant HT": None, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "",
        }])
        september = apply_fnp(row, date(2026, 9, 30))
        self.assertEqual(september.iloc[0]["Montant HT"], Decimal("11250.00"))
        self.assertEqual(september.iloc[0]["TTC"], Decimal("13500.00"))
        edited = row.copy()
        edited.loc[0, "Montant HT"] = Decimal("9000")
        edited = resolve_ht_priority(row, edited)
        self.assertEqual(edited.iloc[0]["Calcul HT"], "")
        self.assertEqual(apply_fnp(edited, self.close).iloc[0]["TTC"], Decimal("10800.00"))

    def test_validation_rules_and_journal_blocks(self):
        valid = pd.DataFrame([{
            "Description": "A", "N° compte": "62266", "Analytique": "RDEXP",
            "Calcul HT": "100", "Montant HT": None, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "",
        }])
        calculated = apply_fnp(valid, self.close)
        validation = validate_fnp(calculated, self.close)
        journal = build_fnp_journal(calculated, self.close, validation)
        self.assertEqual([journal.iloc[i]["Numéro de compte"] for i in range(3)], ["4081", "62266", "445860"])
        self.assertEqual(check_balance(journal)["equilibre"], True)
        for account in ("4081", "445860", "411000", "6"):
            invalid = valid.copy()
            invalid.loc[0, "N° compte"] = account
            self.assertTrue(validate_fnp(invalid, self.close).has_blocking)
        forced = valid.copy()
        forced.loc[0, "TVA forcée"] = 6_000
        self.assertTrue(validate_fnp(forced, self.close).has_blocking)
        forced.loc[0, "TVA forcée"] = 0
        forced.loc[0, "Note"] = "Exonération"
        self.assertFalse(validate_fnp(forced, self.close).has_blocking)

    def test_dynamic_totals_zero_lines_duplicates_and_add_mode(self):
        base = {
            "Description": "Ligne", "N° compte": "62266", "Analytique": "RDEXP",
            "Calcul HT": "100", "Montant HT": None, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "",
        }
        frame = apply_fnp(pd.DataFrame([base] * 100), self.close)
        self.assertEqual(compute_totals(frame)["total_ttc"], Decimal("12000.00"))
        duplicate_validation = validate_fnp(frame.iloc[:2], self.close)
        self.assertTrue(duplicate_validation.has_blocking)
        zeros = pd.DataFrame([{**base, "Calcul HT": "0"}])
        zero_validation = validate_fnp(apply_fnp(zeros, self.close), self.close)
        zero_journal = build_fnp_journal(apply_fnp(zeros, self.close), self.close, zero_validation)
        self.assertEqual(len(zero_journal), 0)
        merged = merge_fnp_frames(frame.iloc[:1], frame.iloc[1:2], "Ajouter")
        self.assertEqual(len(merged), 2)

    def test_detection_variants_and_safe_expression(self):
        content = ("Description;N° compte;Code analytique;Montant HT;TVA %\n"
                    "A;62266;RDEXP;100;20 %\n").encode()
        result = detect(content, "fnp.csv", FNP_SPEC)
        self.assertEqual(result.status, "pret")
        no_total = to_fnp_frame(result)
        self.assertEqual(len(no_total), 1)
        book = Workbook()
        sheet = book.active
        sheet.title = "FNP"
        sheet.append(["*", "Description", "N° compte", "Code analytique", "Montant HT", "TVA %"])
        sheet.append(["*", "A", "62266", "RDEXP", "=100+50", "20"])
        stream = io.BytesIO()
        book.save(stream)
        marker = detect(stream.getvalue(), "marker.xlsx", FNP_SPEC)
        self.assertIn(marker.status, {"pret", "type_incertain"})
        for expression in ("__import__('os')", "open('x')", "(lambda: 1)()", "10**100000"):
            with self.assertRaises(Exception):
                safe_eval(expression)
        self.assertEqual(safe_eval("15000/12*MOIS", {"MOIS": 9}), Decimal("11250"))

    def test_registry_has_five_ordered_buttons(self):
        self.assertEqual([item.code for item in ACTIONS], ["PCA", "FAE", "AAE", "CCA", "FNP"])


if __name__ == "__main__":
    unittest.main()
