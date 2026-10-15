import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

import pandas as pd

from opencell.cutoff.pca import apply_pca
from opencell.cutoff.pca_journal import (
    PcaJournalConfig, build_pca_journal, check_balance, journal_export_allowed,
)
from opencell.cutoff.pca_validation import validate_pca


ROOT = Path(__file__).resolve().parents[1]
CUTOFF = date(2026, 8, 31)


class PcaJournalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        raw = pd.read_csv(ROOT / "tests" / "cutoff" / "fixtures" / "pca_aout_2026.csv", sep=";", encoding="utf-8-sig")
        cls.frame = apply_pca(raw, CUTOFF)
        cls.validation = validate_pca(cls.frame, CUTOFF)

    def test_reference_journal_has_two_balanced_blocks(self):
        journal = build_pca_journal(self.frame, CUTOFF, self.validation)
        self.assertEqual(list(journal.columns), ["Date", "Code journal", "Numéro de compte", "Libellé de pièce", "Libellé de ligne", "Débit", "Crédit", "Famille de catégories", "Catégorie", "Ligne source"])
        self.assertEqual(len(journal), 50)
        self.assertEqual(set(journal.iloc[:25]["Numéro de compte"]), {"706", "7069"})
        self.assertEqual(set(journal.iloc[25:]["Numéro de compte"]), {"4871"})
        self.assertEqual(journal.iloc[0]["Numéro de compte"], "706")
        self.assertEqual(journal.iloc[0]["Débit"], Decimal("31712.88"))
        self.assertEqual(journal.iloc[0]["Catégorie"], "SUTST-FR-T05")
        self.assertEqual(journal.iloc[0]["Libellé de ligne"], "DEMOCLI F-202512-9006")
        self.assertEqual(journal.iloc[0]["Libellé de pièce"], "PCA 8")
        self.assertEqual(journal.iloc[0]["Date"], CUTOFF)
        self.assertEqual(check_balance(journal), {"total_debit": Decimal("966719.05"), "total_credit": Decimal("966719.05"), "ecart": Decimal("0.00"), "equilibre": True})
        self.assertTrue(journal_export_allowed(journal))

    def test_reference_special_rows_and_labels(self):
        journal = build_pca_journal(self.frame, CUTOFF, self.validation)
        eir = journal[journal["Ligne source"] == 3].iloc[0]
        self.assertEqual((eir["Numéro de compte"], eir["Débit"]), ("7069", Decimal("37646.58")))
        future = journal[journal["Ligne source"] == 5].iloc[0]
        self.assertEqual(future["Débit"], Decimal("41517.00"))
        met = journal[journal["Ligne source"] == 27].iloc[0]
        self.assertEqual(met["Débit"], Decimal("22932.53"))
        self.assertNotIn(14, set(journal["Ligne source"]))
        self.assertNotIn(26, set(journal["Ligne source"]))
        self.assertEqual(journal[journal["Ligne source"] == 9].iloc[0]["Libellé de ligne"], "DEMOCLI F-202607-9018")

    def test_format_excel_and_closing_change(self):
        journal = build_pca_journal(self.frame, CUTOFF, self.validation, PcaJournalConfig(format_excel=True))
        self.assertEqual(journal.iloc[0]["Libellé de ligne"], "DEMOCLI 2512-9006")
        september = build_pca_journal(self.frame, date(2026, 9, 30), validate_pca(apply_pca(self.frame, date(2026, 9, 30)), date(2026, 9, 30)))
        self.assertEqual(set(september["Date"]), {date(2026, 9, 30)})
        self.assertEqual(set(september["Libellé de pièce"]), {"PCA 9"})

    def test_zero_pca_option_and_invalid_line_guard(self):
        kept = build_pca_journal(self.frame, CUTOFF, self.validation, PcaJournalConfig(ignore_zero_pca=False))
        self.assertEqual(len(kept), 54)
        invalid = self.frame.copy()
        invalid.loc[0, "Compte"] = "601"
        validation = validate_pca(invalid, CUTOFF)
        journal = build_pca_journal(invalid, CUTOFF, validation)
        self.assertTrue(journal.attrs["has_blocking"])
        self.assertFalse(journal_export_allowed(journal))
        self.assertNotIn(1, set(journal["Ligne source"]))

    def test_custom_columns_are_not_exported(self):
        journal = build_pca_journal(self.frame.assign(Commentaire="note"), CUTOFF, self.validation)
        self.assertNotIn("Commentaire", journal.columns)


if __name__ == "__main__":
    unittest.main()
