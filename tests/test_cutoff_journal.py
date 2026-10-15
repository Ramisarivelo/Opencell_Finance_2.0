import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path
import pandas as pd
from opencell.cutoff.fae import apply_computations
from opencell.cutoff.journal import JournalConfig, build_fae_journal, check_balance, journal_export_allowed
from opencell.cutoff.referentiel import load_vat_referential
from opencell.cutoff.validation import validate_fae

ROOT = Path(__file__).resolve().parents[1]

class FaeJournalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = load_vat_referential(ROOT / "tests" / "cutoff" / "fixtures" / "clients_vat.csv")
        raw = pd.read_csv(ROOT / "tests" / "cutoff" / "fixtures" / "fae_aout_2026.csv", sep=";", encoding="utf-8-sig")
        cls.frame = apply_computations(raw, cls.ref)
        cls.validation = validate_fae(cls.frame, "31/08/2026", cls.ref)

    def test_reference_journal_and_balance(self):
        journal = build_fae_journal(self.frame, "31/08/2026", self.validation)
        self.assertEqual(list(journal.columns), ["Date", "Code journal", "Numéro de compte", "Libellé de pièce", "Libellé de ligne", "Débit", "Crédit", "Famille de catégories", "Catégorie", "Ligne source"])
        self.assertEqual(len(journal), 54)
        self.assertEqual(journal.iloc[0]["Numéro de compte"], "706")
        self.assertEqual(journal.iloc[0]["Crédit"], Decimal("37000.00"))
        self.assertEqual(journal.iloc[0]["Catégorie"], "SUTST-FR-T07")
        self.assertEqual(journal.iloc[0]["Libellé de pièce"], "FAE 8")
        self.assertEqual(journal.iloc[0]["Date"], date(2026, 8, 31))
        self.assertEqual(journal.iloc[0]["Libellé de ligne"], self.frame.iloc[0]["Client"].strip().upper()[:6] + " " + self.frame.iloc[0]["Libellé facture"].strip())
        self.assertEqual(set(journal.iloc[:18]["Numéro de compte"]), {"706"})
        self.assertEqual(set(journal.iloc[18:36]["Numéro de compte"]), {"4181"})
        self.assertEqual(set(journal.iloc[36:]["Numéro de compte"]), {"44587"})
        balance = check_balance(journal)
        self.assertEqual(balance, {"total_debit": Decimal("189548.40"), "total_credit": Decimal("189548.40"), "ecart": Decimal("0.00"), "equilibre": True})
        self.assertTrue(journal_export_allowed(journal))

    def test_worldline_label_is_normalized(self):
        journal = build_fae_journal(self.frame, "31/08/2026", self.validation)
        labels = journal.loc[journal["Ligne source"] == 17, "Libellé de ligne"].tolist()
        self.assertTrue(labels)
        self.assertTrue(labels[0].startswith("DEMOCL "))
        self.assertNotIn("  ", labels[0])

    def test_closing_september_changes_date_and_piece(self):
        journal = build_fae_journal(self.frame, "30/09/2026", self.validation)
        self.assertEqual(set(journal["Date"]), {date(2026, 9, 30)})
        self.assertEqual(set(journal["Libellé de pièce"]), {"FAE 9"})

    def test_excluded_line_is_not_generated(self):
        changed = self.frame.copy()
        changed.loc[0, "Date facturation anticipée"] = "15/08/2026"
        validation = validate_fae(changed, "31/08/2026", self.ref)
        journal = build_fae_journal(changed, "31/08/2026", validation)
        self.assertEqual(len(journal), 51)
        self.assertNotIn(1, set(journal["Ligne source"]))
        self.assertIn(1, journal.attrs["excluded_lines"])

    def test_invalid_line_is_not_generated_and_blocking_is_exposed(self):
        changed = self.frame.copy()
        changed["Montant HT"] = changed["Montant HT"].astype(object)
        changed.loc[0, "Montant HT"] = "abc"
        validation = validate_fae(changed, "31/08/2026", self.ref)
        journal = build_fae_journal(changed, "31/08/2026", validation)
        self.assertEqual(len(journal), 51)
        self.assertTrue(journal.attrs["has_blocking"])
        self.assertFalse(journal_export_allowed(journal))
        self.assertNotIn(1, set(journal["Ligne source"]))

    def test_zero_vat_line_can_omit_or_keep_vat_entry(self):
        changed = self.frame.iloc[[0]].copy()
        changed["TVA %"] = Decimal("0")
        changed["TVA"] = Decimal("0.00")
        changed["TTC"] = Decimal("37000.00")
        validation = validate_fae(changed, "31/08/2026", {"DEMOCLIENTAD": Decimal("0.00")})
        omitted = build_fae_journal(changed, "31/08/2026", validation)
        kept = build_fae_journal(changed, "31/08/2026", validation, JournalConfig(omit_zero_vat=False))
        self.assertEqual(len(omitted), 2)
        self.assertEqual(len(kept), 3)
        self.assertNotIn("44587", set(omitted["Numéro de compte"]))
        self.assertIn("44587", set(kept["Numéro de compte"]))

    def test_custom_columns_are_not_exported(self):
        changed = self.frame.assign(Commentaire=["note"] * len(self.frame))
        journal = build_fae_journal(changed, "31/08/2026", self.validation)
        self.assertNotIn("Commentaire", journal.columns)

if __name__ == "__main__": unittest.main()

