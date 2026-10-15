import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import patch, Mock
import pandas as pd

from opencell.ui.fae_shared_state import next_fae_closing, load_future_draft
from opencell.integrations.pennylane.fae_input import generate_prepared_fae
from opencell.integrations.pennylane.exporter import PennylaneExporter


class FutureFaeTests(unittest.TestCase):
    def test_future_ui_explicit_copy_and_no_overwrite_on_rerun(self):
        from streamlit.testing.v1 import AppTest
        from test_fae_ledger_view import history
        h = history()
        settings = SimpleNamespace(base_url='https://example.invalid', company_id='1', headers=lambda: {})
        extractor = Mock()
        extractor.extract.return_value = h
        script = '''
from datetime import date
from opencell.ui.fae_shared_state import activate_month
from opencell.ui.fae_ledger_view import render_fae_ledger
activate_month(date(2026,4,30))
render_fae_ledger(date(2026,4,30), shared_grid=True, source_closing_date=date(2026,3,31))
'''
        with patch('opencell.ui.fae_ledger_view.load_settings', return_value=settings), \
             patch('opencell.ui.fae_ledger_view.PennylaneClient'), \
             patch('opencell.ui.fae_ledger_view.FaeLedgerExtractor', return_value=extractor):
            app = AppTest.from_string(script, default_timeout=20).run()
            app.button(key='pennylane_extract').click().run()
            self.assertFalse(app.exception)
            app.button(key='fae_create_future').click().run()
            self.assertFalse(app.exception)
            origin = app.session_state['cutoff_fae_ledger_origin']
            self.assertEqual(origin['closing_date'], '2026-04-30')
            self.assertEqual(origin['source_date'], '2026-03-31')
            app.session_state['cutoff_fae_rows'].loc[0, 'Client'] = 'Correction conservée'
            app.run()
            self.assertEqual(app.session_state['cutoff_fae_rows'].loc[0, 'Client'], 'Correction conservée')

    def test_end_of_next_month(self):
        for source, target in [(date(2026,8,31), date(2026,9,30)),
                               (date(2026,9,30), date(2026,10,31)),
                               (date(2026,12,31), date(2027,1,31)),
                               (date(2028,1,31), date(2028,2,29))]:
            self.assertEqual(next_fae_closing(source), target)

    def test_draft_edit_generation_and_payload_date(self):
        source = SimpleNamespace(status='available', history_complete=True, company_id='c',
                                 closing_date='2026-08-31', extracted_at_utc='2026-10-08')
        frame = pd.DataFrame([{'Client':'Client', 'Libellé facture':'Prestation août',
            'Montant HT':100, 'Code analytique':'CODE', 'TVA %':'20 %', 'N° compte':'706',
            'Date début':date(2026,8,1), 'Date fin':date(2026,8,31)}])
        state = {}
        with patch('opencell.ui.fae_shared_state.st.session_state', state):
            self.assertTrue(load_future_draft(source, date(2026,9,30), frame, pd.DataFrame(), 'context'))
            self.assertTrue(state['cutoff_fae_ledger_origin']['future_draft'])
            state['cutoff_fae_rows'].loc[0, 'Montant HT'] = 200
            self.assertFalse(load_future_draft(source, date(2026,9,30), frame, pd.DataFrame(), 'context'))
            self.assertEqual(state['cutoff_fae_rows'].loc[0, 'Montant HT'], 200)
            computed, journal = generate_prepared_fae(state['cutoff_fae_rows'], date(2026,9,30))
        self.assertEqual(frame.iloc[0]['Montant HT'], 100)
        self.assertEqual(source.closing_date, '2026-08-31')
        self.assertEqual(computed.iloc[0]['Date début'], date(2026,8,1))
        client = Mock()
        client.settings.company_id = 'c'
        result = SimpleNamespace(export_allowed=True, cutoff_type='FAE', journal=journal)
        exporter = PennylaneExporter(client)
        args = dict(journal_id='sit', account_ids={'706':'a','4181':'b','44587':'c'}, period='2026-09')
        payload = exporter.simulate(result, **args)['payload']
        self.assertEqual(payload['date'], '2026-09-30')
        self.assertEqual(sum(l['debit'] for l in payload['lines']), 240)
        client.post.assert_not_called()
        journal.loc[0, 'Date'] = date(2026,9,1)
        with self.assertRaises(ValueError):
            exporter.simulate(result, **args)
