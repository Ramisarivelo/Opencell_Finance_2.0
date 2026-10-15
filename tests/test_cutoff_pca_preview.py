import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path
import pandas as pd
from streamlit.testing.v1 import AppTest
from opencell.cutoff.pca import apply_pca
from opencell.cutoff.pca_validation import validate_pca
from opencell.cutoff.pca_journal import build_pca_journal, check_balance
from opencell.ui.pages.cut_off_pca import preview_source, filter_pca_journal

class PreviewTests(unittest.TestCase):
    def setUp(self):
        self.rows = apply_pca(pd.read_csv(Path(__file__).parent/'cutoff/fixtures/pca_aout_2026.csv',sep=';'),date(2026,8,31))

    def test_filter_reference_and_source_collision(self):
        self.rows['Ligne fichier'] = 6
        validation=validate_pca(self.rows,date(2026,8,31))
        journal=build_pca_journal(self.rows,date(2026,8,31),validation)
        selected=filter_pca_journal(preview_source(self.rows,validation),journal,{'account':['7069']})
        self.assertEqual(len(selected),6)
        self.assertEqual(check_balance(selected)['total_debit'],Decimal('44685.96'))
        self.assertEqual(check_balance(journal)['total_debit'],Decimal('966719.05'))

    def test_ui_reference_filter_invalid_then_repair(self):
        app=AppTest.from_file(str(Path(__file__).parent/'cutoff/pca_upload_app.py'),default_timeout=15).run()
        app.session_state['cutoff_pca_rows']=self.rows
        app.session_state['cutoff_pca_editor_version']+=1
        app.run()
        self.assertFalse(app.exception)
        self.assertEqual(len(app.session_state['cutoff_pca_journal']),50)
        self.assertEqual(len(app.session_state['cutoff_pca_validation'].warnings),5)
        self.assertTrue(app.session_state['cutoff_pca_export_allowed'])
        app.multiselect(key='cutoff_pca_filter_account').select('7069').run()
        self.assertFalse(app.exception)
        self.assertEqual(check_balance(app.session_state['cutoff_pca_filtered_journal'])['total_debit'],Decimal('44685.96'))
        broken=self.rows.copy(); broken.loc[0,'Date fin']='2025-01-01'
        app.session_state['cutoff_pca_rows']=broken
        app.session_state['cutoff_pca_editor_version']+=1
        app.run()
        self.assertFalse(app.exception)
        self.assertFalse(app.session_state['cutoff_pca_export_allowed'])
        app.session_state['cutoff_pca_rows']=self.rows
        app.session_state['cutoff_pca_editor_version']+=1
        app.run()
        self.assertTrue(app.session_state['cutoff_pca_export_allowed'])
        doubled=pd.concat([self.rows,self.rows],ignore_index=True)
        app.session_state['cutoff_pca_rows']=doubled
        app.session_state['cutoff_pca_editor_version']+=1
        app.run()
        self.assertFalse(app.exception)
        self.assertFalse(app.session_state['cutoff_pca_export_allowed'])
        self.assertEqual(len(app.session_state['cutoff_pca_validation'].errors),27)
