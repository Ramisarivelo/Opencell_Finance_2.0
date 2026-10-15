import copy
from types import SimpleNamespace
from unittest.mock import Mock,patch
import unittest
from streamlit.testing.v1 import AppTest
from test_fae_ledger_view import history, APP
from opencell.ui.fae_ledger_view import excel_table
from opencell.integrations.pennylane.fae_closing import select_fae_closing
from opencell.ui.fae_entries_view import check_extracted_entries


class FaeEntriesTests(unittest.TestCase):
    def test_modified_or_empty_rows_do_not_generate_source(self):
        base=excel_table(select_fae_closing(history(),'2026-03'))
        self.assertEqual(check_extracted_entries(base,base),[])
        modified=base.copy(); modified.loc[0,'Montant HT']='200'
        self.assertTrue(check_extracted_entries(modified,base))
        self.assertTrue(check_extracted_entries(base.iloc[:0],base))
        modified=base.copy(); modified.loc[0,'Montant HT']='NaN'
        self.assertTrue(check_extracted_entries(modified,base))

    def test_ui_loaded_validate_generate_and_month_reset(self):
        settings=SimpleNamespace(base_url='https://example.invalid',company_id='1',headers=lambda:{'Authorization':'test'})
        extractor=Mock(); original=history(); before=copy.deepcopy(original)
        extractor.extract.return_value=original
        with patch('opencell.ui.fae_ledger_view.load_settings',return_value=settings), \
             patch('opencell.ui.fae_ledger_view.PennylaneClient'), \
             patch('opencell.ui.fae_ledger_view.FaeLedgerExtractor',return_value=extractor):
            app=AppTest.from_string(APP).run()
            app.button(key='pennylane_extract').click().run()
            self.assertFalse(app.exception)
            self.assertTrue(any(s.value=='Écritures FAE' for s in app.subheader))
            generate=next(b for b in app.button if b.label=='Générer l’écriture comptable')
            self.assertTrue(generate.disabled)
            next(b for b in app.button if b.label=='Valider les écritures').click().run()
            generate=next(b for b in app.button if b.label=='Générer l’écriture comptable')
            self.assertFalse(generate.disabled)
            generate.click().run()
            self.assertFalse(app.exception)
            self.assertTrue(any('restitution des lignes' in s.value for s in app.subheader))
            self.assertEqual(original,before)
            self.assertEqual(extractor.extract.call_count,1)
            app.selectbox[0].select('2026-07-31').run()
            self.assertFalse(any('restitution des lignes' in s.value for s in app.subheader))
            self.assertTrue(next(b for b in app.button if b.label=='Générer l’écriture comptable').disabled)
