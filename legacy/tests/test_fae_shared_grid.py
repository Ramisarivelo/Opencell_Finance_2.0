from datetime import date
from unittest.mock import patch
import unittest
from streamlit.testing.v1 import AppTest
from test_fae_ledger_view import history
from opencell.integrations.pennylane.fae_closing import select_fae_closing
from opencell.ui.fae_ledger_view import excel_table,journal_table
from opencell.ui.fae_shared_state import activate_month,load_extracted_rows


class SharedGridTests(unittest.TestCase):
    def test_source_not_reloaded_and_months_isolated(self):
        state={}; result=select_fae_closing(history(),'2026-03')
        with patch('opencell.ui.fae_shared_state.st.session_state',state):
            activate_month(date(2026,3,31))
            self.assertTrue(load_extracted_rows(result,excel_table(result),journal_table(result),'test'))
            state['cutoff_fae_rows'].loc[0,'Client']='Correction client'
            self.assertFalse(load_extracted_rows(result,excel_table(result),journal_table(result),'test'))
            self.assertEqual(state['cutoff_fae_rows'].loc[0,'Client'],'Correction client')
            activate_month(date(2026,7,31))
            self.assertTrue(state['cutoff_fae_rows'].empty)
            activate_month(date(2026,3,31))
            self.assertEqual(state['cutoff_fae_rows'].loc[0,'Client'],'Correction client')

    def test_same_editor_both_modes_preserves_edits(self):
        app_code='''
from datetime import date
import streamlit as st
from opencell.ui.fae_shared_state import activate_month,load_extracted_rows
from opencell.ui.pages.cut_off_fae import render_fae
from opencell.ui.fae_ledger_view import excel_table,journal_table
from opencell.integrations.pennylane.fae_closing import select_fae_closing
from test_fae_ledger_view import history
activate_month(date(2026,3,31))
mode=st.radio('Mode FAE',['Consulter Pennylane','Saisie manuelle existante'])
if mode=='Consulter Pennylane' and st.button('Extraire test'):
    result=select_fae_closing(history(),'2026-03')
    from opencell.integrations.pennylane.fae_input import prepare_fae_input
    load_extracted_rows(result,prepare_fae_input(result)[0],journal_table(result),'test')
render_fae(date(2026,3,31))
'''
        change = [False]
        def editor(data, **kwargs):
            result=data.copy(deep=True)
            if change[0] and len(result):
                result.loc[0,'Client']='Modifié'
                change[0]=False
            return result
        with patch('opencell.ui.pages.cut_off_fae.numbered_data_editor',side_effect=editor), \
             patch('opencell.ui.pages.cut_off_fae._load_draft_if_available'), \
             patch('opencell.ui.pages.cut_off_fae._draft_controls'), \
             patch('opencell.ui.pages.cut_off_fae._referential',return_value={}):
            app=AppTest.from_string(app_code).run()
            next(b for b in app.button if b.label=='Extraire test').click().run()
            self.assertFalse(app.exception)
            version=app.session_state['cutoff_fae_editor_version']
            editor_key=f'cutoff_fae_editor_v{version}'
            change[0]=True
            app.run()
            self.assertEqual(app.session_state['cutoff_fae_rows'].loc[0,'Client'],'Modifié')
            app.radio[0].set_value('Saisie manuelle existante').run()
            self.assertFalse(app.exception)
            self.assertEqual(app.session_state['cutoff_fae_editor_version'],version)
            self.assertEqual(app.session_state['cutoff_fae_rows'].loc[0,'Client'],'Modifié')
            self.assertEqual(float(app.session_state['cutoff_fae_rows'].loc[0,'TVA']),20)
            app.radio[0].set_value('Consulter Pennylane').run()
            self.assertFalse(app.exception)
            self.assertEqual(app.session_state['cutoff_fae_rows'].loc[0,'Client'],'Modifié')
            app.button(key='cutoff_fae_validate').click().run()
            self.assertFalse(app.exception)
            self.assertFalse(app.session_state['cutoff_fae_export_allowed'])
