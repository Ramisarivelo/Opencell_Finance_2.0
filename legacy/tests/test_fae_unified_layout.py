from types import SimpleNamespace
from unittest.mock import Mock, patch
import unittest
from streamlit.testing.v1 import AppTest
from test_fae_ledger_view import history


class UnifiedFaeLayoutTests(unittest.TestCase):
    def test_extraction_loads_only_editor_and_local_edits_survive(self):
        script='''
from datetime import date
from opencell.ui.fae_shared_state import activate_month
from opencell.ui.fae_ledger_view import render_fae_ledger
from opencell.ui.pages.cut_off_fae import render_fae
closing=date(2026,3,31)
activate_month(closing)
render_fae_ledger(closing,shared_grid=True)
render_fae(closing)
'''
        settings=SimpleNamespace(base_url='https://example.invalid',company_id='1',headers=lambda:{'Authorization':'test'})
        extractor=Mock(); extractor.extract.return_value=history()
        change=[False]; calls=[]
        def editor(frame,**kwargs):
            calls.append(kwargs['key'])
            output=frame.copy()
            if change[0] and len(output):
                output.loc[0,'Client']='Client corrigé'
                change[0]=False
            return output
        with patch('opencell.ui.fae_ledger_view.load_settings',return_value=settings), \
             patch('opencell.ui.fae_ledger_view.PennylaneClient'), \
             patch('opencell.ui.fae_ledger_view.FaeLedgerExtractor',return_value=extractor), \
             patch('opencell.ui.pages.cut_off_fae._load_draft_if_available'), \
             patch('opencell.ui.pages.cut_off_fae._draft_base',return_value=__import__('pathlib').Path('tests/nonexistent_fae_drafts')), \
             patch('opencell.ui.pages.cut_off_fae._referential',return_value={}), \
             patch('opencell.ui.pages.cut_off_fae.numbered_data_editor',side_effect=editor):
            app=AppTest.from_string(script).run()
            self.assertFalse(app.exception)
            self.assertEqual(len(app.radio),0)
            self.assertTrue(any(x.label == 'Importer un fichier FAE' for x in app.expander))
            self.assertTrue(any(x.label=='Colonnes personnalisées' for x in app.expander))
            self.assertTrue(any(x.label=='Brouillon local' for x in app.expander))
            calls.clear()
            app.button(key='pennylane_extract').click().run()
            self.assertFalse(app.exception)
            self.assertEqual(len(calls),1)
            self.assertEqual(len(app.session_state['cutoff_fae_rows']),1)
            self.assertEqual(float(app.session_state['cutoff_fae_rows'].iloc[0]['TVA']),20)
            change[0]=True
            app.run(); app.run()
            self.assertFalse(app.exception)
            self.assertEqual(app.session_state['cutoff_fae_rows'].iloc[0]['Client'],'Client corrigé')
            self.assertEqual(extractor.extract.call_count,1)
            self.assertTrue(any(b.label=='Valider et générer l’écriture comptable' for b in app.button))
