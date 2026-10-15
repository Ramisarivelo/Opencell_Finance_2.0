from io import BytesIO
from unittest.mock import patch
import unittest
import pandas as pd
from openpyxl import load_workbook
from streamlit.testing.v1 import AppTest
from opencell.export.excel import export_fae as real_export

APP='''
from datetime import date
import pandas as pd
import streamlit as st
from opencell.cutoff.schema import FAE_COLUMNS
from opencell.ui.pages.cut_off_fae import render_fae,init_fae_state
init_fae_state()
if 'seeded' not in st.session_state:
    st.session_state['seeded']=True
    st.session_state['cutoff_fae_rows']=pd.DataFrame([{'Client':'Client A','Libellé facture':'Support A',
        'Montant HT':100,'Code analytique':'CODE-A','TVA %':'20 %','N° compte':'706','Commentaire':'initial'}],
        columns=[*FAE_COLUMNS,'Commentaire'])
    st.session_state['cutoff_fae_custom_columns']=['Commentaire']
    st.session_state['cutoff_fae_custom_column_types']={'Commentaire':'texte'}
    ORIGIN
render_fae(date(2026,8,31))
'''

class FaeUnifiedExportsTests(unittest.TestCase):
    def test_both_sources_three_exports_contain_edited_cells(self):
        for extracted in (False,True):
            with self.subTest(extracted=extracted):
                captured={}; change=[False]
                def editor(frame,**kw):
                    result=frame.copy()
                    if change[0]:
                        result.loc[0,'Montant HT']=250
                        result.loc[0,'Commentaire']='modification conservée'
                        change[0]=False
                    return result
                def export(frame,journal,**kw):
                    content=real_export(frame,journal,**kw)
                    captured[kw['sheets']]=content
                    return content
                code=APP.replace('ORIGIN',"st.session_state['cutoff_fae_ledger_origin']={'closing_date':'2026-08-31'}" if extracted else 'pass')
                with patch('opencell.ui.pages.cut_off_fae.numbered_data_editor',side_effect=editor), \
                     patch('opencell.ui.pages.cut_off_fae._load_draft_if_available'), \
                     patch('opencell.ui.pages.cut_off_fae._draft_controls'), \
                     patch('opencell.ui.pages.cut_off_fae._referential',return_value={}), \
                     patch('opencell.ui.pages.cut_off_fae.export_fae',side_effect=export):
                    app=AppTest.from_string(code).run()
                    app.button(key='cutoff_fae_validate').click().run()
                    self.assertFalse(app.exception)
                    self.assertTrue(any(e.label=="Filtres de l'aperçu" for e in app.expander))
                    self.assertEqual(set(captured),{'input','ecriture','both'})
                    change[0]=True
                    app.run()
                    self.assertFalse(app.session_state['cutoff_fae_validated'])
                    captured.clear()
                    app.button(key='cutoff_fae_validate').click().run()
                    self.assertFalse(app.exception)
                    self.assertTrue(app.session_state['cutoff_fae_export_allowed'])
                    self.assertEqual(set(captured),{'input','ecriture','both'})
                    for kind,content in captured.items():
                        book=load_workbook(BytesIO(content),data_only=True)
                        self.assertEqual(len(book.sheetnames),2 if kind=='both' else 1)
                        values=[c.value for sheet in book for row in sheet for c in row]
                        self.assertIn(250,values)
                        self.assertIn(300,values)
                        if kind in {'input','both'}:
                            self.assertIn('modification conservée',values)
                    app.checkbox(key='cutoff_export_filtered').check().run()
                    self.assertFalse(app.exception)
                    self.assertEqual(set(captured),{'input','ecriture','both'})

    def test_journal_edits_persist_export_and_block_imbalance(self):
        for extracted in (False, True):
            with self.subTest(extracted=extracted):
                captured = {}
                def export(frame, journal, **kw):
                    content = real_export(frame, journal, **kw)
                    captured[kw['sheets']] = content
                    return content
                code = APP.replace('ORIGIN', "st.session_state['cutoff_fae_ledger_origin']={'closing_date':'2026-09-30'}" if extracted else 'pass').replace('2026,8,31', '2026,9,30')
                with patch('opencell.ui.pages.cut_off_fae.numbered_data_editor', side_effect=lambda frame, **kw: frame.copy()), \
                     patch('opencell.ui.pages.cut_off_fae._load_draft_if_available'), \
                     patch('opencell.ui.pages.cut_off_fae._draft_controls'), \
                     patch('opencell.ui.pages.cut_off_fae._referential', return_value={}), \
                     patch('opencell.ui.pages.cut_off_fae.export_fae', side_effect=export):
                    app = AppTest.from_string(code).run()
                    app.button(key='cutoff_fae_validate').click().run()
                    self.assertFalse(app.exception)
                    def edit(changes):
                        widget = next(e for e in app.dataframe if e.proto.editing_mode != 0)
                        # Applique les mêmes deltas que le navigateur au vrai st.data_editor.
                        key = widget.proto.id.split('-')[-1]
                        app.session_state[key] = {'edited_rows': changes, 'added_rows': [], 'deleted_rows': []}
                        app.run()
                        self.assertFalse(app.exception)
                    edit({0: {'Libellé de ligne': 'Journal corrigé'}})
                    self.assertEqual(app.session_state['cutoff_fae_journal'].iloc[0]['Libellé de ligne'], 'Journal corrigé')
                    app.checkbox(key='cutoff_export_filtered').check().run()
                    self.assertEqual(app.session_state['cutoff_fae_journal'].iloc[0]['Libellé de ligne'], 'Journal corrigé')
                    for kind in ('ecriture', 'both'):
                        book = load_workbook(BytesIO(captured[kind]), data_only=True)
                        self.assertIn('Journal corrigé', [c.value for sheet in book for row in sheet for c in row])
                    captured.clear()
                    edit({0: {'Crédit': 101}})
                    self.assertFalse(app.session_state['cutoff_fae_export_allowed'])
                    self.assertNotIn('ecriture', captured)
                    app.button(key='cutoff_fae_validate').click().run()
                    self.assertTrue(app.session_state['cutoff_fae_export_allowed'])
                    self.assertNotEqual(app.session_state['cutoff_fae_journal'].iloc[0]['Libellé de ligne'], 'Journal corrigé')
                    self.assertFalse(any('Reconstitution locale' in w.value for w in app.warning))
