"""Tests hors navigateur de la grille AAE (tâche 7)."""
import unittest
from decimal import Decimal
from datetime import date

import pandas as pd

from opencell.cutoff.aae import apply_aae, compute_totals
from opencell.cutoff.aae_journal import build_aae_journal, check_balance
from opencell.cutoff.aae_validation import validate_aae
from opencell.cutoff.referentiel import load_vat_referential
from opencell.ui.pages.cut_off_aae import editor_frame, merge_aae_frames, _preview_source, filter_aae_journal


class AaeUiGridTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = load_vat_referential({"DEMOCLIENTAA": {"soumis_tva": "oui", "taux": "20%"},
                                        "DEMOCLIENTAC": {"soumis_tva": "non", "taux": "0"}})

    def test_editor_formats_rate_dates_and_calculated_columns(self):
        source = pd.DataFrame([{
            "Client": "DEMOCLIENTAA", "Libellé facture": "Remise", "Montant HT": Decimal("1234.56"),
            "Code analytique": "ANA", "TVA %": Decimal("0.20"), "TVA": Decimal("246.91"),
            "TTC": Decimal("1481.47"), "N° compte": "706", "Date début": date(2026, 4, 1),
            "Date fin": date(2026, 6, 30), "Raisons": "Remise", "Actions": "Avoir",
            "Source": "Manuel", "Ligne fichier": None, "Statut": None,
        }])
        view = editor_frame(source, {})
        self.assertEqual(view.iloc[0]["TVA %"], "20 %")
        self.assertEqual(view.iloc[0]["Date début"].date().isoformat(), "2026-04-01")
        self.assertEqual(float(view.iloc[0]["TVA"]), 246.91)
        self.assertIn("Sélection", view.columns)

    def test_more_than_six_rows_are_included_in_total(self):
        source = pd.DataFrame([{
            "Client": "DEMOCLIENTAA", "Libellé facture": f"Avoir {i}", "Montant HT": Decimal("100"),
            "Code analytique": "ANA", "N° compte": "706", "TVA %": "20 %",
        } for i in range(8)])
        computed = apply_aae(source, self.ref)
        totals = compute_totals(computed)
        self.assertEqual(len(computed), 8)
        self.assertEqual(totals["total_ht"], Decimal("800.00"))
        self.assertEqual(totals["total_tva"], Decimal("160.00"))
        self.assertEqual(totals["total_ttc"], Decimal("960.00"))
        self.assertTrue(totals["coherent"])

    def test_merge_replace_and_append(self):
        existing = pd.DataFrame([{"Client": "A", "Montant HT": 1}])
        imported = pd.DataFrame([{"Client": "B", "Montant HT": 2}])
        replaced = merge_aae_frames(existing, imported, "Remplacer")
        appended = merge_aae_frames(existing, imported, "Ajouter")
        self.assertEqual(replaced["Client"].tolist(), ["B"])
        self.assertEqual(appended["Client"].tolist(), ["A", "B"])

    def test_filter_keeps_correct_source_positions_when_zero_vat_is_omitted(self):
        source = pd.DataFrame([
            {"Client": "DEMOCLIENTAA", "Libellé facture": "A", "Montant HT": 100, "Code analytique": "ANA", "TVA %": "20 %", "N° compte": "706"},
            {"Client": "DEMOCLIENTAC", "Libellé facture": "B", "Montant HT": 100, "Code analytique": "ANA", "TVA %": "0 %", "N° compte": "7069"},
        ])
        computed = apply_aae(source, self.ref)
        validation = validate_aae(computed, "31/08/2026", self.ref)
        journal = build_aae_journal(computed, "31/08/2026", validation)
        preview_source = _preview_source(computed, validation)
        filtered = filter_aae_journal(preview_source, journal, {"account": ["7069"]})
        self.assertEqual(len(filtered), 2)  # débit 7069 + crédit 419800, sans TVA nulle
        self.assertEqual(set(filtered["Ligne source"]), {2})
        self.assertTrue(check_balance(journal)["equilibre"])


if __name__ == "__main__":
    unittest.main()
