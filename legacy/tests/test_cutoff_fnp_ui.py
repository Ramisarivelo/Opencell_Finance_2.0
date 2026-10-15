"""Tests de la grille FNP hors rendu Streamlit."""
import unittest
from datetime import date
from decimal import Decimal

import pandas as pd

from opencell.cutoff.fnp import apply_fnp
from opencell.cutoff.fnp_validation import validate_fnp
from opencell.ui.pages.cut_off_fnp import (apply_default_vat, build_fnp_preview, editor_frame,
                                            filter_fnp_frame, merge_fnp_frames,
                                            reconciliation_4081,
                                            recalculate_fnp_frame)


class FnpGridTests(unittest.TestCase):
    close = date(2026, 8, 31)

    def test_expression_is_recalculated_and_typed_for_editor(self):
        source = pd.DataFrame([{
            "Description": "SMA CONSULTING CIR 2025",
            "N° compte": "62266",
            "Analytique": "RDEXP",
            "Calcul HT": "15000/12*8",
            "Montant HT": None,
            "Taux TVA (%)": 20,
            "TVA forcée": None,
            "TVA": None,
            "TTC": None,
            "Note": "",
            "Source": "",
            "Ligne fichier": None,
            "Statut": None,
        }])
        edited = editor_frame(source)
        result = recalculate_fnp_frame(source, edited, self.close)
        self.assertEqual(result.iloc[0]["Montant HT"], Decimal("10000.00"))
        self.assertEqual(result.iloc[0]["TVA"], Decimal("2000.00"))
        self.assertEqual(result.iloc[0]["TTC"], Decimal("12000.00"))

    def test_direct_amount_edit_clears_previous_expression(self):
        source = pd.DataFrame([{
            "Description": "Ligne", "N° compte": "62266", "Analytique": "RDEXP",
            "Calcul HT": "15000/12*8", "Montant HT": None, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "",
            "Source": "Manuel", "Ligne fichier": None, "Statut": None,
        }])
        edited = editor_frame(source)
        edited.loc[0, "Montant HT"] = 9000.0
        result = recalculate_fnp_frame(source, edited, self.close)
        self.assertEqual(result.iloc[0]["Calcul HT"], "")
        self.assertEqual(result.iloc[0]["Montant HT"], Decimal("9000.00"))
        self.assertEqual(result.iloc[0]["TTC"], Decimal("10800.00"))

    def test_closing_month_recalculates_mois_without_mutating_source(self):
        source = pd.DataFrame([{
            "Description": "Ligne", "N° compte": "62266", "Analytique": "RDEXP",
            "Calcul HT": "15000/12*MOIS", "Montant HT": None, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "",
            "Source": "Manuel", "Ligne fichier": None, "Statut": None,
        }])
        result = recalculate_fnp_frame(source, editor_frame(source), date(2026, 9, 30))
        self.assertEqual(result.iloc[0]["Montant HT"], Decimal("11250.00"))
        self.assertEqual(source.iloc[0]["Montant HT"], None)

    def test_merge_replace_and_append_do_not_mutate_sources(self):
        existing = pd.DataFrame([{"Description": "A", "Montant HT": Decimal("10")}])
        imported = pd.DataFrame([{"Description": "B", "Montant HT": Decimal("20")}])
        replaced = merge_fnp_frames(existing, imported, "Remplacer")
        appended = merge_fnp_frames(existing, imported, "Ajouter")
        self.assertEqual(replaced["Description"].tolist(), ["B"])
        self.assertEqual(appended["Description"].tolist(), ["A", "B"])
        self.assertEqual(existing["Description"].tolist(), ["A"])
        with self.assertRaises(ValueError):
            merge_fnp_frames(existing, imported, "Inconnu")

    def test_preview_validation_and_4081_reconciliation(self):
        source = pd.DataFrame([{
            "Description": "Ligne", "N° compte": "62266", "Analytique": "RDEXP",
            "Calcul HT": "15000/12*8", "Montant HT": None, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "",
            "Source": "Manuel", "Ligne fichier": None, "Statut": None,
        }])
        calculated = apply_fnp(source, self.close)
        validation = validate_fnp(calculated, self.close)
        journal, report = build_fnp_preview(calculated, self.close, validation)
        self.assertEqual(len(journal), 3)
        self.assertTrue(report["balance"]["equilibre"])
        self.assertEqual(reconciliation_4081(calculated, "12000")["ecart_4081"], Decimal("0.00"))

    def test_filter_does_not_mutate_frame(self):
        source = pd.DataFrame([{
            "Description": "A", "N° compte": "62266", "Analytique": "RDEXP",
            "Calcul HT": "100", "Montant HT": None, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "",
            "Source": "Manuel", "Ligne fichier": None, "Statut": None,
        }, {
            "Description": "B", "N° compte": "62300", "Analytique": "AUTRE",
            "Calcul HT": "200", "Montant HT": None, "Taux TVA (%)": 20,
            "TVA forcée": None, "TVA": None, "TTC": None, "Note": "",
            "Source": "Import : f.xlsx", "Ligne fichier": 2, "Statut": None,
        }])
        calculated = apply_fnp(source, self.close)
        validation = validate_fnp(calculated, self.close)
        filtered = filter_fnp_frame(calculated, validation, {"analytic": ["RDEXP"]})
        self.assertEqual(filtered["Description"].tolist(), ["A"])
        self.assertEqual(len(calculated), 2)

    def test_default_vat_only_fills_nonzero_lines(self):
        frame = pd.DataFrame([{"Montant HT": 100, "Taux TVA (%)": None},
                              {"Montant HT": 0, "Taux TVA (%)": None},
                              {"Montant HT": 100, "Taux TVA (%)": 5}])
        result = apply_default_vat(frame)
        self.assertEqual(result["Taux TVA (%)"].iloc[0], Decimal("20"))
        self.assertTrue(pd.isna(result["Taux TVA (%)"].iloc[1]))
        self.assertEqual(result["Taux TVA (%)"].iloc[2], 5)
        self.assertTrue(pd.isna(frame["Taux TVA (%)"].iloc[0]))


if __name__ == "__main__":
    unittest.main()
