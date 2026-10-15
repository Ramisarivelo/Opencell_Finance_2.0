"""Tests de génération de l'écriture comptable AAE (tâche 5)."""
import unittest
from decimal import Decimal
from pathlib import Path

import pandas as pd

from opencell.cutoff.aae import apply_aae
from opencell.cutoff.aae_journal import (
    AaeJournalConfig, EXCEL_AAE_COLUMNS, build_aae_journal,
    check_balance, journal_export_allowed,
)
from opencell.cutoff.aae_validation import validate_aae
from opencell.cutoff.referentiel import load_vat_referential

ROOT = Path(__file__).resolve().parents[1]


class AaeJournalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = load_vat_referential({
            "DEMOCLIENTAZ": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAA": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAC": {"soumis_tva": "non", "taux": "0"},
            "DEMOCLIENTAL": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAF": {"soumis_tva": "oui", "taux": "20%"},
        })
        raw = pd.read_csv(ROOT / "tests/cutoff/fixtures/aae_aout_2026.csv", sep=";", encoding="utf-8-sig")
        cls.frame = apply_aae(raw, cls.ref)
        cls.validation = validate_aae(cls.frame, "31/08/2026", cls.ref)

    def test_reference_generates_three_blocks_and_balances(self):
        journal = build_aae_journal(self.frame, "31/08/2026", self.validation)
        self.assertEqual(len(journal), 14)
        self.assertEqual(journal.iloc[0]["Numéro de compte"], "706")
        self.assertEqual(journal.iloc[0]["Débit"], Decimal("5000.00"))
        self.assertEqual(journal.iloc[0]["Crédit"], None)
        self.assertEqual(journal.iloc[0]["Catégorie"], "SUTST-FR-T20")
        self.assertEqual(journal.iloc[0]["Libellé de pièce"], "AAE 8")
        self.assertEqual(journal.iloc[0]["Code journal"], "SI")
        self.assertEqual(journal.iloc[0]["Famille de catégories"], "PL")
        self.assertEqual(journal.iloc[0]["Date"].isoformat(), "2026-08-31")
        balance = check_balance(journal)
        self.assertEqual(balance["total_debit"], Decimal("25934.86"))
        self.assertEqual(balance["total_credit"], Decimal("25934.86"))
        self.assertTrue(balance["equilibre"])
        self.assertTrue(journal_export_allowed(journal))

    def test_same_label_on_three_entries_and_zero_vat_is_omitted(self):
        journal = build_aae_journal(self.frame, "31/08/2026", self.validation)
        labels = journal[journal["Ligne source"] == 1]["Libellé de ligne"].tolist()
        self.assertEqual(len(labels), 3)
        self.assertEqual(len(set(labels)), 1)
        self.assertEqual(sum(journal["Numéro de compte"] == "445871"), 4)
        self.assertEqual(sum(journal["Numéro de compte"] == "7069"), 1)

    def test_configuration_options(self):
        journal = build_aae_journal(self.frame, "30/09/2026", self.validation,
                                    AaeJournalConfig(omit_zero_vat=False, format_excel=True,
                                                     excel_column_names=True))
        self.assertEqual(len(journal), 15)
        self.assertEqual(tuple(journal.columns), EXCEL_AAE_COLUMNS)
        self.assertEqual(journal.iloc[0]["Numéro pièce"], "AAE 9")
        self.assertIn(" -  ", journal.iloc[0]["Libellé mouvement"])
        self.assertEqual(check_balance(journal)["equilibre"], True)

    def test_invalid_rows_are_excluded_and_export_blocked(self):
        invalid = self.frame.copy()
        invalid.loc[0, "Montant HT"] = -1
        invalid.loc[0, "TVA"] = Decimal("-0.20")
        invalid.loc[0, "TTC"] = Decimal("-1.20")
        validation = validate_aae(invalid, "31/08/2026", self.ref)
        journal = build_aae_journal(invalid, "31/08/2026", validation)
        self.assertNotIn(1, journal["Ligne source"].tolist())
        self.assertFalse(journal_export_allowed(journal))
        self.assertTrue(journal.attrs["has_blocking"])

    def test_empty_frame(self):
        empty = pd.DataFrame(columns=self.frame.columns)
        statuses = validate_aae(empty, "31/08/2026", self.ref)
        journal = build_aae_journal(empty, "31/08/2026", statuses)
        self.assertTrue(journal.empty)
        self.assertTrue(check_balance(journal)["equilibre"])


if __name__ == "__main__":
    unittest.main()
