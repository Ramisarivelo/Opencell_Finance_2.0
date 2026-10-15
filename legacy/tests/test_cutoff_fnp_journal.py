import unittest
from datetime import date
from decimal import Decimal

import pandas as pd

from opencell.cutoff.fnp import apply_fnp
from opencell.cutoff.fnp_journal import (FNP_JOURNAL_COLUMNS, FnpJournalConfig,
                                         build_fnp_journal, check_balance,
                                         journal_export_allowed)
from opencell.cutoff.fnp_validation import validate_fnp

CLOSE = date(2026, 8, 31)


def row(**values):
    return {"Description": "Description", "N° compte": "62266", "Analytique": "GAXXX",
            "Calcul HT": "", "Montant HT": 100, "Taux TVA (%)": 20, "TVA forcée": None,
            "TVA": None, "TTC": None, "Note": "", **values}


class FnpJournalTests(unittest.TestCase):
    def _journal(self, rows, config=None):
        frame = apply_fnp(pd.DataFrame(rows), CLOSE)
        statuses = validate_fnp(frame, CLOSE)
        return frame, statuses, build_fnp_journal(frame, CLOSE, statuses, config)

    def test_three_blocks_reference_shape_and_balance(self):
        rows = [row(Description=f"Ligne {i}", **{"Montant HT": amount, "Taux TVA (%)": rate,
                    "TVA forcée": forced, "Note": "Justification" if forced is not None else ""})
                for i, (amount, rate, forced) in enumerate([(10000, 20, None), (43333.33, 20, None),
                    (13333.33, 20, None), (0, 20, None), (5625, 20, 0), (5460, 0, None),
                    (15066.67, 20, None), (504, 20, None)], 1)]
        frame, statuses, journal = self._journal(rows)
        self.assertEqual(tuple(journal.columns), FNP_JOURNAL_COLUMNS)
        self.assertEqual(len(journal), 15)  # 7 retained x 2 + TVA
        self.assertEqual(journal.iloc[0]["Numéro de compte"], "4081")
        self.assertEqual(journal.iloc[0]["Crédit"], Decimal("12000.00"))
        self.assertEqual(journal.iloc[7]["Numéro de compte"], "62266")
        self.assertEqual(journal.iloc[7]["Débit"], Decimal("10000.00"))
        self.assertEqual(journal.iloc[-1]["Numéro de compte"], "445860")
        self.assertEqual(journal.iloc[-1]["Débit"], Decimal("16447.47"))
        self.assertEqual(journal.iloc[-1]["Libellé de ligne"], "TVA sur FNP")
        self.assertEqual(check_balance(journal), {"total_debit": Decimal("109769.80"),
            "total_credit": Decimal("109769.80"), "ecart": Decimal("0.00"), "equilibre": True})
        self.assertTrue(journal_export_allowed(journal))

    def test_complete_reference_has_31_entries_and_expected_totals(self):
        expressions = ["0", "15000/12*8", "130000*0.5*8/12", "69000*0.5*8/12",
                      "69000*0.5*8/12", "40000*0.5*8/12", "40000*0.5*8/12", "9000/12*8",
                      "0", "0", "13500/12*5", "0", "0", "3600", "21*260", "0", "0",
                      "15066.67", "0", "504", "100+210+661", "0", "1297.86", "111"]
        zero_rate = {14, 15, 21, 23, 24}
        rows = [row(Description=f"Ligne {i}", **{"Calcul HT": expression, "Montant HT": 0,
                    "Taux TVA (%)": 0 if i in zero_rate else 20,
                    "TVA forcée": 0 if i == 11 else None,
                    "Note": "Taxe hors TVA" if i == 11 else ""}) for i, expression in enumerate(expressions, 1)]
        frame, statuses, journal = self._journal(rows)
        self.assertEqual(len(journal), 31)
        self.assertEqual(check_balance(journal)["total_debit"], Decimal("194149.66"))
        self.assertEqual(check_balance(journal)["total_credit"], Decimal("194149.66"))
        self.assertEqual(journal.iloc[0]["Crédit"], Decimal("12000.00"))
        self.assertEqual(journal.iloc[14]["Crédit"], Decimal("111.00"))
        self.assertEqual(journal.iloc[15]["Débit"], Decimal("10000.00"))
        self.assertEqual(journal.iloc[-1]["Débit"], Decimal("29514.14"))
        self.assertEqual(journal.attrs["retained_line_count"], 15)

    def test_zero_option_and_no_vat_block(self):
        rows = [row(**{"Montant HT": 0, "Taux TVA (%)": 0}), row(**{"Montant HT": 10, "Taux TVA (%)": 0})]
        _, statuses, journal = self._journal(rows, {"ignore_zero_amounts": False})
        self.assertEqual(len(journal), 4)  # deux crédits et deux débits, aucune ligne TVA
        self.assertTrue(check_balance(journal)["equilibre"])

    def test_invalid_line_blocks_export_but_valid_lines_remain(self):
        rows = [row(**{"Montant HT": 100}), row(**{"Description": "Invalide", "N° compte": "4081"})]
        _, statuses, journal = self._journal(rows)
        self.assertTrue(journal.attrs["has_blocking"])
        self.assertFalse(journal_export_allowed(journal))
        self.assertEqual(len(journal), 3)
        self.assertIn(2, journal.attrs["excluded_lines"])

    def test_labels_dates_and_configuration(self):
        frame, statuses, journal = self._journal([row(Description="  IRIADE   ASSURANCE  ", **{"Montant HT": 10, "Taux TVA (%)": 0})],
                                                   FnpJournalConfig(debit_column="D", credit_column="C"))
        self.assertEqual(journal.iloc[0]["Libellé de ligne"], "IRIADE ASSURANCE")
        self.assertEqual(journal.iloc[1]["Libellé de ligne"], "IRIADE ASSURANCE")
        self.assertEqual(journal.iloc[0]["Date"], CLOSE)
        self.assertEqual(journal.iloc[0]["Libellé de pièce"], "FNP 8")
        self.assertEqual(journal.iloc[0]["C"], Decimal("10.00"))
        self.assertEqual(journal.iloc[1]["D"], Decimal("10.00"))
        self.assertTrue(check_balance(journal)["equilibre"])


if __name__ == "__main__":
    unittest.main()
