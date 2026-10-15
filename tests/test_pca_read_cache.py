import unittest
from copy import deepcopy
from datetime import date
from opencell.integrations.pennylane.pca_read_cache import prepare_cache, stamp_cache
from opencell.integrations.pennylane.pca_loading import load_all_batches, map_lines
from opencell.integrations.pennylane.schemas import PennylaneDocument


class CacheTests(unittest.TestCase):
    def test_old_invoice_stays_eligible_and_second_read_avoids_requests(self):
        doc = PennylaneDocument(id='old', document_type='customer_invoice', raw={
            'invoice_number': 'OPEN_FR-202606-1017', 'date': '2026-06-01',
            'customer_name': 'Client', 'currency': 'EUR', 'categories': []})
        class Client:
            calls = 0
            def get(self, path, params):
                self.calls += 1
                return {'items': [{'label': 'Licence | 01/06/2026 - 31/05/2027',
                                   'amount_excl_tax': '12000', 'analytic_code': 'CODE'}]}
        client = Client()
        for documents, state, progress in load_all_batches(client, [doc]):
            pass
        cache = stamp_cache([doc], state, now=1000)
        prepared, reused = prepare_cache([doc], cache, '', now=1100)
        self.assertEqual(reused, 1)
        client.calls = 0
        for documents, state, progress in load_all_batches(client, [doc], prepared):
            pass
        self.assertEqual(client.calls, 0)
        frame, _, counts, _ = map_lines(documents, date(2026, 9, 30))
        self.assertEqual(counts['eligible'], 1)
        self.assertEqual(frame.iloc[0]['N° facture'], 'OPEN_FR-202606-1017')
        # L'expiration reste basée sur la lecture effective, pas sur chaque réutilisation.
        cache = stamp_cache([doc], state, now=1100)
        self.assertEqual(prepare_cache([doc], cache, '', now=1601)[1], 0)
        self.assertEqual(prepare_cache([doc], cache, '', force=True, now=1100)[1], 0)
        self.assertEqual(prepare_cache([doc], cache, 'autre', now=1100)[1], 0)
        changed = deepcopy(doc)
        changed.raw['updated_at'] = '2026-10-08'
        self.assertEqual(prepare_cache([changed], cache, '', now=1100)[1], 0)
        new = PennylaneDocument(id='new', document_type='customer_invoice', raw={})
        selected, reused = prepare_cache([doc, new], cache, '', now=1100)
        self.assertEqual(reused, 1)
        self.assertNotIn('new', selected['invoices'])

    def test_incomplete_and_error_entries_never_reused(self):
        doc = PennylaneDocument(id='x', document_type='customer_invoice', raw={})
        for entry in ({'complete': False}, {'complete': True, 'analytics_complete': True, 'error': {'http': 500}}):
            cache = stamp_cache([doc], {'company_id': 'c', 'invoices': {'x': entry}}, now=1000)
            self.assertEqual(prepare_cache([doc], cache, 'c', now=1100)[1], 0)


class PersistentOptimizationTests(unittest.TestCase):
    def test_disk_roundtrip_and_corrupt_cache(self):
        from tempfile import TemporaryDirectory
        from opencell.integrations.pennylane.pca_read_cache import save_disk_cache, read_disk_cache, cache_path
        with TemporaryDirectory() as directory:
            cache = {'company_id': 'test', 'invoices': {'1': {'lines': []}}}
            save_disk_cache(cache, 'api', directory)
            self.assertEqual(read_disk_cache('test', 'api', directory)['invoices'], cache['invoices'])
            self.assertIsNone(read_disk_cache('other', 'api', directory))
            self.assertIsNone(read_disk_cache('test', 'other-api', directory))
            cache_path('test', 'api', directory).write_text('{invalid')
            self.assertIsNone(read_disk_cache('test', 'api', directory))

    def test_changelog_pagination_changes_and_fallback(self):
        from opencell.integrations.pennylane.pca_read_cache import unchanged_invoice_ids
        docs = [PennylaneDocument(id=k, document_type='customer_invoice', raw={}) for k in ('a','b')]
        state = {'company_id': '', 'invoices': {k: {'complete': True, 'analytics_complete': True, 'lines': []} for k in ('a','b')}}
        cache = stamp_cache(docs, state, now=1000)
        class Client:
            def __init__(self, pages): self.pages, self.calls = iter(pages), []
            def get(self, path, params):
                self.calls.append(params)
                return next(self.pages)
        client = Client([{'items': [{'id':'a','operation':'update'}], 'has_more':True, 'next_cursor':'next'},
                         {'items':[], 'has_more':False}])
        unchanged, _ = unchanged_invoice_ids(client, docs, cache, now=2000)
        self.assertEqual(unchanged, {'b'})
        self.assertNotIn('start_date', client.calls[1])
        selected, count = prepare_cache(docs, cache, '', now=2000, verified_unchanged=unchanged)
        self.assertEqual(count, 1)
        self.assertNotIn('analytics_complete', selected['invoices']['b'])
        self.assertEqual(unchanged_invoice_ids(Client([{'items': [], 'has_more': True}]), docs, cache, now=2000)[0], set())
        self.assertEqual(prepare_cache(docs, cache, '', now=90000, verified_unchanged={'b'})[1], 0)

    def test_period_filter_avoids_enrichment_and_preserves_closure_change(self):
        from opencell.integrations.pennylane.pca_loading import load_batch
        class Client:
            def __init__(self): self.calls = []
            def get(self, path, params):
                self.calls.append(path)
                if path.startswith('/customers/'):
                    return {'id':42, 'name':'Client'}
                raise AssertionError(path)
        docs = [PennylaneDocument(id=str(i), document_type='customer_invoice', raw={
            'customer': {'id':42}, 'categories':[], 'currency':'EUR', 'invoice_number':str(i),
            'invoice_lines':[{'label':label, 'amount_excl_tax':'12000', 'analytic_code':'CODE'}]})
            for i,label in enumerate(('Licence | août', 'Licence | 01/01/2026 - 30/06/2026'))]
        client = Client()
        out,state,progress = load_batch(client, docs, closing_date=date(2026,9,30))
        self.assertEqual(progress['pending'], 0)
        self.assertEqual(client.calls, [])
        _,_,counts,audit = map_lines(out,date(2026,9,30))
        self.assertEqual(counts['expired_excluded'], 1)
        self.assertEqual(len(audit['expired']), 1)
        out,state,progress = load_batch(client, docs, state, closing_date=date(2026,3,31))
        self.assertEqual(client.calls, ['/customers/42'])
        frame,_,counts,_ = map_lines(out,date(2026,3,31))
        self.assertEqual(counts['eligible'], 1)
        self.assertEqual(frame.iloc[0]['Client'], 'Client')


class ClosingDiagnosticTests(unittest.TestCase):
    def test_august_excludes_june_but_keeps_annual_and_unknown_diagnostic(self):
        from opencell.integrations.pennylane.pca_loading import pca_period_diagnostic, pca_empty_message
        labels = ['Support | 01/01/2026 - 30/06/2026', 'Licence | 01/07/2026 - 30/06/2027',
                  'Support | août', 'Audit environnemental', '']
        docs = [PennylaneDocument(id=str(i), document_type='customer_invoice', raw={
            'customer_name':'Test', 'currency':'EUR', 'date':'2026-07-01',
            'invoice_lines':[{'label':label, 'amount_excl_tax':'1200', 'analytic_code':'TEST'}]})
            for i,label in enumerate(labels)]
        frame,_,counts,audit = map_lines(docs,date(2026,8,31))
        self.assertEqual(counts, {'lines':5, 'eligible':1, 'monthly_excluded':1, 'quarantine':2, 'expired_excluded':1})
        self.assertEqual(frame.iloc[0]['Date fin'],date(2027,6,30))
        self.assertEqual(audit['expired'][0]['Date fin'],date(2026,6,30))
        self.assertEqual(pca_period_diagnostic(audit)['Nombre de lignes'].sum(),2)
        message=pca_empty_message({**counts,'eligible':0},date(2026,8,31))
        self.assertIn('31/08/2026',message)
        self.assertIn("ne permettent pas de conclure",message)
        self.assertIn('2 ligne(s) en quarantaine',message)
