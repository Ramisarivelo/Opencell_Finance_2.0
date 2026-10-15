"""Tâche 12 : extourne externe, export exclusif de la clôture choisie."""
import unittest
from datetime import date
from io import BytesIO
from pathlib import Path

import openpyxl
import pandas as pd

from opencell.cutoff.aae import apply_aae
from opencell.cutoff.aae_import import AAE_SPEC, to_aae_frame
from opencell.cutoff.aae_journal import build_aae_journal
from opencell.cutoff.aae_validation import validate_aae
from opencell.cutoff.detection import detect
from opencell.cutoff.referentiel import load_vat_referential
from opencell.export.excel import export_aae


class AaeReversalPolicyTests(unittest.TestCase):
    def setUp(self):
        self.ref = load_vat_referential({'DEMOCLIENTAZ': {'soumis_tva': 'oui', 'taux': '20%'}})

    def assert_closing_only(self, raw, closing):
        rows = apply_aae(raw, self.ref)
        validation = validate_aae(rows, closing, self.ref)
        self.assertFalse(validation.has_blocking)
        journal = build_aae_journal(rows, closing, validation)
        for mode, sheets in [('input', ['AAE_Input']), ('ecriture', ['AAE_Ecriture']),
                             ('both', ['AAE_Input', 'AAE_Ecriture'])]:
            with self.subTest(mode=mode, closing=closing):
                book = openpyxl.load_workbook(BytesIO(export_aae(rows, journal, sheets=mode)))
                try:
                    self.assertEqual(book.sheetnames, sheets)
                    if 'AAE_Ecriture' in book:
                        sheet = book['AAE_Ecriture']
                        self.assertEqual(sheet.max_row, 6)  # en-tête, 3 écritures, total, contrôle
                        for row in range(2, 5):
                            self.assertEqual(sheet.cell(row, 1).value.date(), closing)
                            self.assertEqual(sheet.cell(row, 4).value, f'AAE {closing.month}')
                        self.assertEqual([sheet.cell(r, 3).value for r in range(2, 5)],
                                         ['706', '419800', '445871'])
                        self.assertEqual([sheet.cell(r, 6).value for r in range(2, 5)], [5000, None, 1000])
                        self.assertEqual([sheet.cell(r, 7).value for r in range(2, 5)], [None, 6000, None])
                finally:
                    book.close()

    def test_manual_closing_never_adds_reversal_or_previous_period(self):
        raw = pd.DataFrame([{'Client': 'DEMOCLIENTAZ', 'Libellé facture': 'Avoir',
                             'Montant HT': 5000, 'Code analytique': 'SUTST-FR-T20',
                             'TVA %': '20 %', 'N° compte': '706',
                             'Date début': None, 'Date fin': None,
                             'Raisons': '', 'Actions': ''}])
        for closing in (date(2026, 8, 31), date(2026, 9, 30)):
            self.assert_closing_only(raw, closing)

    def test_real_workbook_historical_block_is_not_imported(self):
        path = Path('C:/Users/User1/Downloads/20260831_Opencell_Cut-off.xlsx')
        if not path.exists():
            self.skipTest('Classeur de référence absent')
        detected = detect(path.read_bytes(), path.name, AAE_SPEC)
        rows = to_aae_frame(detected)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows['Ligne fichier'].tolist(), [6])
        self.assert_closing_only(rows, date(2026, 8, 31))


if __name__ == '__main__':
    unittest.main()
