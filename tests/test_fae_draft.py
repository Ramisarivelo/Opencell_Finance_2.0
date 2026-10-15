import copy
import json
from types import SimpleNamespace
from unittest.mock import Mock, patch
import unittest
from streamlit.testing.v1 import AppTest
from test_fae_ledger_view import history, APP
from opencell.integrations.pennylane.fae_draft import create_fae_draft, update_fae_draft


class FaeDraftTests(unittest.TestCase):
    def test_source_isolated_and_dates_explicit(self):
        h=history()
        before=copy.deepcopy(h)
        d=create_fae_draft(h,'2026-07')
        self.assertEqual(d.source_date,'2026-03-31')
        self.assertEqual(d.target_date,'2026-07-31')
        self.assertEqual(d.rows[0]['Date'],'2026-07-31')
        self.assertEqual(json.loads(d.source_snapshot_json)['rows'][0]['source']['date'],'2026-03-31')
        self.assertFalse(d.validated)
        rows=copy.deepcopy(d.rows)
        rows[0]['Balance']='-999.12'
        d.validated=True
        new=update_fae_draft(d,rows)
        self.assertFalse(new.validated)
        self.assertEqual(new.revision,1)
        self.assertEqual(new.source_hash,d.source_hash)
        self.assertEqual(h,before)
        self.assertNotEqual(new.rows,d.rows)
        self.assertEqual(len(new.changes),1)

    def test_no_reprise_for_existing_future_only_or_incomplete(self):
        for month in ['2026-03','2026-02']:
            with self.assertRaises(ValueError): create_fae_draft(history(),month)
        h=history(); h.complete=False
        with self.assertRaises(ValueError): create_fae_draft(h,'2026-07')
        h=history(); h.rows=[]
        with self.assertRaises(ValueError): create_fae_draft(h,'2026-07')

    def test_uses_previous_not_global_latest(self):
        h=history()
        row=copy.deepcopy(h.rows[0]); row['source']['date']='2026-09-30'
        h.rows.append(row)
        self.assertEqual(create_fae_draft(h,'2026-07').source_date,'2026-03-31')

    def test_source_tamper_and_wrong_target_block(self):
        d=create_fae_draft(history(),'2026-07')
        rows=copy.deepcopy(d.rows); rows[0]['Date']='2026-03-31'
        with self.assertRaises(ValueError): update_fae_draft(d,rows)
        d.source_snapshot_json='{}'
        with self.assertRaises(ValueError): update_fae_draft(d,d.rows)

    def test_add_remove_traced(self):
        d=create_fae_draft(history(),'2026-07')
        new=update_fae_draft(d,[])
        self.assertEqual(len(new.changes[0]['before']),2)
        self.assertEqual(new.rows,[])
        added=update_fae_draft(new,d.rows[:1])
        self.assertEqual(added.revision,2)
        self.assertEqual(len(added.rows),1)

    def test_ui_explicit_creation_no_extra_api_and_target_isolation(self):
        settings=SimpleNamespace(base_url='https://example.invalid',company_id='1',headers=lambda:{'Authorization':'test'})
        extractor=Mock(); extractor.extract.return_value=history()
        with patch('opencell.ui.fae_ledger_view.load_settings',return_value=settings), \
             patch('opencell.ui.fae_ledger_view.PennylaneClient'), \
             patch('opencell.ui.fae_ledger_view.FaeLedgerExtractor',return_value=extractor):
            app=AppTest.from_string(APP).run()
            app.button(key='pennylane_extract').click().run()
            self.assertFalse(any(b.key=='fae_create_draft' for b in app.button))
            app.selectbox[0].select('2026-07-31').run()
            self.assertEqual(len(app.session_state['fae_local_drafts']),0)
            app.button(key='fae_create_draft').click().run()
            self.assertEqual(len(app.exception),0)
            self.assertEqual(extractor.extract.call_count,1)
            self.assertEqual(len(app.session_state['fae_local_drafts']),1)
            self.assertTrue(any('Brouillon repris de 2026-03-31 pour 2026-07-31' in s.value for s in app.subheader))
            save=next(b for b in app.button if b.label=='Enregistrer les modifications du brouillon')
            save.click().run()
            self.assertEqual(len(app.exception),0)
            next(b for b in app.button if b.label=='Contrôler le brouillon').click().run()
            self.assertEqual(len(app.exception),0)
            self.assertTrue(any('Balance doit être' in e.value for e in app.error))
            self.assertTrue(any('Export comptable bloqué' in e.value for e in app.error))
            app.selectbox[0].select('2026-03-31').run()
            self.assertFalse(any('Brouillon repris' in s.value for s in app.subheader))
            app.selectbox[0].select('2026-07-31').run()
            self.assertTrue(any('Brouillon repris' in s.value for s in app.subheader))
            self.assertEqual(extractor.extract.call_count,1)
