import copy
from datetime import date
from types import SimpleNamespace
from unittest.mock import Mock, patch
import unittest

from streamlit.testing.v1 import AppTest
from opencell.integrations.pennylane.fae_ledger_extraction import FaeLedgerResult
from opencell.integrations.pennylane.fae_closing import select_fae_closing
from opencell.ui.fae_ledger_view import COLUMNS, EXCEL_COLUMNS, business_table, anomaly_table, excel_table, journal_table


def history():
    return FaeLedgerResult(complete=True, company_id='1', source_count=2,
        scope={'source':'/ledger_entry_lines','journal':'SIT','accounts':['706','44587'],
               'debit':'0','date_rule':'end_of_month','period':'all dates returned by API'},
        rows=[{'source': {'id':1,'date':'2026-03-31','credit':'100'},
               'invoice_label':'Pièce A','account_number':'706','balance':'-100.50',
               'destination_pl_labels':['A','B']},
              {'source': {'id':2,'date':'2026-03-31','credit':'20'},
               'invoice_label':'Pièce A','account_number':'44587','balance':None,
               'destination_pl_labels':[]}],
        warnings=[{'line_id':2,'code':'BALANCE_CONVENTION_UNVERIFIED'}])


APP = '''
from datetime import date
import streamlit as st
from opencell.ui.fae_ledger_view import render_fae_ledger
month = st.selectbox('Mois', ['2026-03-31', '2026-07-31'])
render_fae_ledger(date.fromisoformat(month))
'''


class FaeLedgerViewTests(unittest.TestCase):
    def test_exact_columns_sign_no_duplicates_no_ht(self):
        h = history()
        before = copy.deepcopy(h)
        table = business_table(select_fae_closing(h, '2026-03'))
        self.assertEqual(list(table.columns), COLUMNS)
        self.assertEqual(len(table), 2)
        self.assertEqual(table.iloc[0]['Balance'], '-100.50')
        self.assertIsNone(table.iloc[1]['Balance'])
        self.assertEqual(table.iloc[0]['Category: Destination P&L'], 'A ; B')
        self.assertEqual(h,before)

    def test_excel_headers_and_component_amounts(self):
        h=history()
        h.rows[0]['source']['debit']='0'
        h.rows[1]['source']['debit']='0'
        result=select_fae_closing(h,'2026-03')
        table=excel_table(result)
        self.assertEqual(list(table),EXCEL_COLUMNS)
        self.assertEqual(table.iloc[0]['Montant HT'],'100')
        self.assertIsNone(table.iloc[1]['Montant HT'])
        self.assertEqual(table.iloc[1]['TVA'],'20')
        self.assertTrue(table['Client'].isna().all())
        self.assertTrue(table['TTC'].isna().all())
        self.assertEqual(len(journal_table(result)),2)

    def test_incomplete_no_display(self):
        h = history()
        h.complete=False
        r=select_fae_closing(h,'2026-03')
        self.assertTrue(business_table(r).empty)
        self.assertEqual(list(business_table(r)),COLUMNS)
        self.assertIn('HISTORY_INCOMPLETE', anomaly_table(h,r)['Motif'].tolist())

    def test_streamlit_click_month_refresh_failure(self):
        settings=SimpleNamespace(base_url='https://example.invalid',company_id='1',headers=lambda:{'Authorization':'test'})
        extractor=Mock()
        extractor.extract.side_effect=[history(), RuntimeError('private response')]
        with patch('opencell.ui.fae_ledger_view.load_settings',return_value=settings), \
             patch('opencell.ui.fae_ledger_view.PennylaneClient'), \
             patch('opencell.ui.fae_ledger_view.FaeLedgerExtractor',return_value=extractor):
            app=AppTest.from_string(APP).run()
            self.assertEqual(len(app.exception),0)
            app.button(key='pennylane_extract').click().run()
            self.assertEqual(len(app.exception),0)
            self.assertEqual(list(app.dataframe[-2].value),EXCEL_COLUMNS)
            self.assertEqual(len(app.dataframe[-1].value),2)
            self.assertTrue(any('Anomalies' in e.label for e in app.expander))
            app.selectbox[0].select('2026-07-31').run()
            self.assertEqual(extractor.extract.call_count,1)
            self.assertEqual(len(app.dataframe[-1].value),0)
            self.assertIn('pas encore disponibles',app.warning[0].value)
            app.button(key='pennylane_extract').click().run()
            self.assertEqual(len(app.exception),0)
            self.assertEqual(len(app.dataframe),0)
            self.assertIn('Extraction interrompue',app.error[0].value)
            self.assertNotIn('private response',app.error[0].value)
