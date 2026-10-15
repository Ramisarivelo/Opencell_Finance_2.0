import unittest
from datetime import date
from decimal import Decimal

import pandas as pd

from opencell.cutoff.cca import apply_cca
from opencell.cutoff.cca_journal import (
    CcaJournalConfig,
    build_cca_journal,
    check_balance,
    journal_export_allowed,
)
from opencell.cutoff.cca_validation import validate_cca


CLOSE = date(2026, 8, 31)


def base_row(**changes):
    value = {
        "Date facture": date(2026, 4, 1),
        "Fournisseur": "  LINKEDIN   SALES NAVIGATOR - DMR  ",
        "Date début": date(2026, 1, 1),
        "Date fin": date(2026, 12, 31),
        "N° compte": "6168",
        "Montant HT": "100,00",
        "Analytique": "GAXXX",
        "Ligne fichier": 6,
    }
    value.update(changes)
    return value


class CcaJournalTests(unittest.TestCase):
    def prepared(self, rows):
        frame = apply_cca(pd.DataFrame(rows), CLOSE)
        return frame, validate_cca(frame, CLOSE)

    def test_two_blocks_and_balance(self):
        frame, statuses = self.prepared([base_row()])
        journal = build_cca_journal(frame, CLOSE, statuses)
        self.assertEqual(len(journal), 2)
        self.assertEqual(journal.iloc[0]["Numéro de compte"], "6168")
        self.assertEqual(journal.iloc[0]["Crédit"], Decimal("33.42"))
        self.assertEqual(journal.iloc[1]["Numéro de compte"], "486")
        self.assertEqual(journal.iloc[1]["Débit"], Decimal("33.42"))
        self.assertEqual(journal.iloc[0]["Libellé de ligne"], "LINKEDIN SALES NAVIGATOR - DMR")
        self.assertEqual(journal.iloc[0]["Libellé de ligne"], journal.iloc[1]["Libellé de ligne"])
        self.assertEqual(journal.iloc[0]["Libellé de pièce"], "CCA 8")
        self.assertEqual(journal.iloc[0]["Code journal"], "SIT")
        self.assertEqual(check_balance(journal)["equilibre"], True)

    def test_invalid_line_previewed_never_exportable(self):
        frame = pd.DataFrame([base_row(**{"N° compte": "486"})])
        statuses = validate_cca(frame, CLOSE)
        journal = build_cca_journal(frame, CLOSE, statuses)
        self.assertEqual(len(journal), 0)
        self.assertTrue(journal.attrs["has_blocking"])
        self.assertFalse(journal_export_allowed(journal))

    def test_zero_cca_option(self):
        rows = [base_row(**{"Date début": date(2026, 1, 1), "Date fin": date(2026, 1, 31)})]
        frame, statuses = self.prepared(rows)
        omitted = build_cca_journal(frame, CLOSE, statuses)
        included = build_cca_journal(frame, CLOSE, statuses, {"ignore_zero_cca": False})
        self.assertEqual(len(omitted), 0)
        self.assertEqual(len(included), 2)
        self.assertEqual(included.iloc[0]["Crédit"], Decimal("0.00"))

    def test_forced_cca_and_closing_month(self):
        row = base_row(**{"Date début": date(2026, 2, 1), "Date fin": date(2026, 2, 28), "CCA forcé": "10", "Note": "Ajustement validé"})
        frame, statuses = self.prepared([row])
        journal = build_cca_journal(frame, CLOSE, statuses)
        self.assertEqual(len(journal), 2)
        self.assertEqual(journal.iloc[0]["Crédit"], Decimal("10.00"))
        september = apply_cca(pd.DataFrame([base_row()]), date(2026, 9, 30))
        september_status = validate_cca(september, date(2026, 9, 30))
        september_journal = build_cca_journal(september, date(2026, 9, 30), september_status)
        self.assertEqual(september_journal.iloc[0]["Date"], date(2026, 9, 30))
        self.assertEqual(september_journal.iloc[0]["Libellé de pièce"], "CCA 9")

    def test_custom_columns_are_not_exported(self):
        frame, statuses = self.prepared([base_row(Commentaire="interne")])
        journal = build_cca_journal(frame, CLOSE, statuses)
        self.assertNotIn("Commentaire", journal.columns)
        self.assertEqual(journal.attrs["source_line_count"], 1)
        self.assertEqual(journal.attrs["generated_line_count"], 2)


if __name__ == "__main__":
    unittest.main()
