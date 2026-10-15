import unittest
from unittest.mock import patch
from datetime import date
from decimal import Decimal
from pathlib import Path

import pandas as pd

from opencell.ui.pages.cut_off_cca import (editor_frame, merge_cca_frames, recalculate_cca_frame, _detect_cached,
                                                   preview_source, filter_cca_journal)
from opencell.cutoff.cca_validation import validate_cca
from opencell.cutoff.cca_import import CCA_SPEC, to_cca_frame
from opencell.cutoff.cca_journal import build_cca_journal, check_balance
from opencell.cutoff.detection import detect
from opencell.cutoff.cca import apply_cca
from opencell.cutoff.cca_validation import validate_cca


class CcaUiGridTests(unittest.TestCase):
    def test_recalculate_manual_entry(self):
        source = pd.DataFrame([{
            "Date facture": "FNP", "Fournisseur": "LSN MULTIRISQUE",
            "Date début": date(2026, 1, 1), "Date fin": date(2026, 12, 31),
            "N° compte": "6168", "Montant HT": Decimal("1128.59"),
            "Analytique": "GAXXX", "Source": "Manuel",
        }])
        result = recalculate_cca_frame(source, date(2026, 8, 31))
        self.assertEqual(result.iloc[0]["Jours période"], 365)
        self.assertEqual(result.iloc[0]["Jours restants"], 122)
        self.assertEqual(result.iloc[0]["CCA"], Decimal("377.23"))
        self.assertEqual(result.iloc[0]["Charge de l'exercice"], Decimal("751.36"))

    def test_editor_preserves_fnp_and_percentage_display(self):
        source = pd.DataFrame([{
            "Date facture": "FNP", "Fournisseur": "X", "Date début": date(2026, 1, 1),
            "Date fin": date(2026, 12, 31), "N° compte": "6168", "Montant HT": Decimal("100"),
            "Analytique": "GAXXX", "Jours période": 365, "Jours restants": 122,
            "Prorata": Decimal("0.3342"), "CCA": Decimal("33.42"),
            "Charge de l'exercice": Decimal("66.58"), "CCA forcé": None,
            "Note": "", "Source": "Manuel", "Ligne fichier": None, "Statut": "valide",
        }])
        view = editor_frame(source)
        self.assertEqual(view.iloc[0]["Date facture"], "FNP")
        self.assertEqual(view.iloc[0]["Prorata"], "33.42 %")
        self.assertEqual(float(view.iloc[0]["CCA"]), 33.42)
        self.assertIn("Sélection", view.columns)

    def test_merge_replace_and_append(self):
        existing = pd.DataFrame([{"Fournisseur": "A", "Montant HT": 1}])
        imported = pd.DataFrame([{"Fournisseur": "B", "Montant HT": 2}])
        self.assertEqual(merge_cca_frames(existing, imported, "Remplacer")["Fournisseur"].tolist(), ["B"])
        self.assertEqual(merge_cca_frames(existing, imported, "Ajouter")["Fournisseur"].tolist(), ["A", "B"])


    def test_duplicate_import_is_blocked_by_validation(self):
        content = "Date facture;Fournisseur;Date début;Date fin;N° compte;Montant HT;Analytique\n01/01/2026;X;01/01/2026;31/12/2026;6168;100;GAXXX\n".encode()
        frame = to_cca_frame(detect(content, "cca.csv", CCA_SPEC))
        merged = merge_cca_frames(frame, frame, "Ajouter")
        self.assertTrue(validate_cca(merged, date(2026, 8, 31)).errors)
        self.assertEqual(len(frame), 1)

    def test_unchanged_upload_uses_detection_cache(self):
        _detect_cached.clear()
        with patch("opencell.ui.pages.cut_off_cca.detect", return_value=None) as detector:
            _detect_cached(b"cache-test", "cca.csv", True)
            _detect_cached(b"cache-test", "cca.csv", True)
            self.assertEqual(detector.call_count, 1)
            _detect_cached(b"cache-test", "cca.csv", False)
            self.assertEqual(detector.call_count, 2)
        _detect_cached.clear()



    def test_reference_validation_and_journal_are_balanced(self):
        path = Path(r"C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx")
        if not path.exists():
            self.skipTest("Classeur de référence non présent")
        detected = detect(path.read_bytes(), path.name, CCA_SPEC)
        frame = apply_cca(to_cca_frame(detected), date(2026, 8, 31))
        validation = validate_cca(frame, date(2026, 8, 31))
        journal = build_cca_journal(frame, date(2026, 8, 31), validation)
        balance = check_balance(journal)
        self.assertEqual(len(journal), 44)
        self.assertEqual(len(validation.errors), 0)
        self.assertEqual(len(validation.warnings), 2)
        self.assertEqual(balance["total_debit"], Decimal("45570.27"))
        self.assertEqual(balance["total_credit"], Decimal("45570.27"))
        self.assertTrue(balance["equilibre"])

    def test_filters_keep_general_totals_and_filter_both_blocks(self):
        frame = pd.DataFrame([{
            "Fournisseur": "A", "Analytique": "XFAFR", "N° compte": "6168",
            "Montant HT": Decimal("100"), "Date début": date(2026, 1, 1),
            "Date fin": date(2026, 12, 31), "Date facture": "FNP", "Source": "Manuel",
        }, {
            "Fournisseur": "B", "Analytique": "GAXXX", "N° compte": "6141",
            "Montant HT": Decimal("200"), "Date début": date(2026, 1, 1),
            "Date fin": date(2026, 12, 31), "Date facture": "FNP", "Source": "Import : x",
        }])
        frame = apply_cca(frame, date(2026, 8, 31))
        validation = validate_cca(frame, date(2026, 8, 31))
        journal = build_cca_journal(frame, date(2026, 8, 31), validation)
        source = preview_source(frame, validation)
        filtered = filter_cca_journal(source, journal, {"analytic": ["XFAFR"]})
        self.assertEqual(len(filtered), 2)
        self.assertEqual(check_balance(journal)["total_debit"], Decimal("100.27"))
        self.assertEqual(check_balance(filtered)["total_debit"], Decimal("33.42"))
        self.assertEqual(journal.attrs["generated_line_count"], 4)


if __name__ == "__main__":
    unittest.main()
