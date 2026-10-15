"""Contrats du nouveau service FAE, distinct de l'ancien mapping facture."""
import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

from opencell.integrations.pennylane.fae_ledger_extraction import FaeLedgerExtractor


def page(items, more=False, cursor=None):
    return {'items': items, 'has_more': more, 'next_cursor': cursor}


def line(i=1, **values):
    return {'id': i, 'date': '2026-08-31', 'debit': '0', 'credit': '100',
            'journal': {'id': 10}, 'ledger_account': {'id': 20, 'number': '706'},
            'ledger_entry': {'id': 30}, 'categories': [], **values}


class Client:
    def __init__(self, pages=None):
        self.pages = pages or [page([line()])]
        self.calls = []
        self.details = {
            '/ledger_entries/30': {'id': 30, 'label': 'Pièce SIT',
                'ledger_entry_lines': [{'id': i} for i in range(1, 50)]},
            '/ledger_accounts/20': {'id': 20, 'number': '706'},
            '/journals/11': {'id': 11, 'code': 'VT'},
        }

    def get_current_company(self):
        return SimpleNamespace(id='1')

    def get(self, path, params=None):
        self.calls.append((path, copy.deepcopy(params)))
        if path == '/ledger_accounts':
            return page([{'id': 20, 'number': '706'}, {'id': 21, 'number': '44587'}])
        if path == '/journals':
            return page([{'id': 10, 'code': 'SIT'}])
        if path == '/category_groups':
            return page([{'id': 40, 'label': 'Destination P&L'}])
        if path == '/ledger_entry_lines':
            index = sum(p == path for p, _ in self.calls) - 1
            result = self.pages[index]
            if isinstance(result, Exception):
                raise result
            return copy.deepcopy(result)
        return copy.deepcopy(self.details[path])


class FaeLedgerExtractionTests(unittest.TestCase):
    def extract(self, client, **kw):
        return FaeLedgerExtractor(client, **kw).extract(company_id='1')

    def test_pagination_cache_and_audit(self):
        client = Client([page([line()], True, 'a'), page([line(2)])])
        r = self.extract(client)
        self.assertTrue(r.complete)
        self.assertEqual(len(r.rows), 2)
        self.assertEqual(sum(p == '/ledger_entries/30' for p, _ in client.calls), 1)
        queries = [q for p, q in client.calls if p == '/ledger_entry_lines']
        self.assertEqual(queries[1]['cursor'], 'a')
        self.assertEqual(json.loads(queries[0]['filter'])[0]['field'], 'journal_id')
        self.assertEqual(json.loads(queries[0]['filter'])[1],
                         {'field': 'ledger_account_id', 'operator': 'in', 'value': [20, 21]})
        self.assertIsNone(r.rows[0]['balance'])
        self.assertEqual(r.rows[0]['source']['credit'], '100')
        with TemporaryDirectory() as d:
            data = json.loads(r.write_audit(Path(d)/'audit.json').read_text(encoding='utf-8'))
            self.assertTrue(data['complete'])
            self.assertEqual(len(data['raw_pages']), 6)

    def test_all_local_filters(self):
        rows = [line(), line(2, ledger_account={'number': '44587'}),
                line(3, ledger_account={'number': '7069'}), line(4, debit='1'),
                line(5, debit=None), line(6, debit='NaN'), line(7, debit=True),
                line(8, date='2026-08-30'), line(9, date='2026-02-30'),
                line(10, journal={'id': 11}), line(11, date=None)]
        r = self.extract(Client([page(rows)]))
        self.assertTrue(r.complete)
        self.assertEqual(len(r.rows), 2)
        self.assertEqual(len(r.exclusions), 9)
        reasons = {v for e in r.exclusions for v in e['reasons']}
        self.assertEqual(reasons, {'ACCOUNT_NOT_ALLOWED', 'DEBIT_NOT_ZERO', 'DEBIT_INVALID',
                                  'DATE_NOT_END_OF_MONTH', 'DATE_INVALID', 'JOURNAL_NOT_SIT'})

    def test_calendar_month_ends(self):
        for d in ['2024-02-29', '2026-02-28', '2026-04-30', '2026-12-31']:
            with self.subTest(date=d):
                r = self.extract(Client([page([line(date=d)])]))
                self.assertTrue(r.complete)
                self.assertEqual(len(r.rows), 1)

    def test_incomplete_never_exposes_rows(self):
        cases = [
            ([page([line()], True, 'a'), RuntimeError('secret body')], {}, 'API_OR_SCHEMA_ERROR'),
            ([page([line()], True, 'a'), page([line(2)], True, 'a')], {}, 'REPEATED_CURSOR'),
            ([page([line()], True, None)], {}, 'INCOMPLETE_PAGINATION'),
            ([page([line()], True, 'a')], {'max_pages': 1}, 'MAX_PAGES_REACHED'),
            ([page([line()], True, 'a'), page([line()])], {}, 'DUPLICATE_ID'),
            ([{'items': [line()]}], {}, 'INVALID_PAGE_SCHEMA'),
            ([page([line()], False, 'a')], {}, 'INCONSISTENT_PAGINATION'),
            ([page([line()])], {'max_requests': 2}, 'MAX_REQUESTS_REACHED'),
        ]
        for pages, options, code in cases:
            with self.subTest(code=code):
                r = self.extract(Client(pages), **options)
                self.assertFalse(r.complete)
                self.assertEqual(r.rows, [])
                self.assertEqual(r.errors[0]['code'], code)
                self.assertNotIn('secret body', str(r.errors))
                self.assertTrue(r.raw_pages)

    def test_reference_failure_blocks_whole_batch(self):
        c = Client([page([line(), line(2, ledger_entry={'id': 999})])])
        r = self.extract(c)
        self.assertFalse(r.complete)
        self.assertEqual(r.rows, [])

    def test_account_resolution_cached_and_categories_no_duplication(self):
        cats = [{'id': 50, 'label': 'A', 'category_group': {'id': 40}},
                {'id': 51, 'label': 'B', 'category_group': {'id': 40}}]
        c = Client([page([line(ledger_account={'id': 20}, categories=cats),
                         line(2, ledger_account={'id': 20}, categories=cats)])])
        r = self.extract(c)
        self.assertTrue(r.complete)
        self.assertEqual(len(r.rows), 2)
        self.assertEqual(r.rows[0]['destination_pl_labels'], ['A', 'B'])
        self.assertEqual(sum(p == '/ledger_accounts/20' for p, _ in c.calls), 1)

    def test_company_mismatch_blocks_before_data_read(self):
        c = Client()
        r = FaeLedgerExtractor(c).extract(company_id='2')
        self.assertFalse(r.complete)
        self.assertFalse(c.calls)

    def test_empty_is_complete(self):
        r = self.extract(Client([page([])]))
        self.assertTrue(r.complete)
        self.assertEqual(r.rows, [])

    def test_missing_reference_id_is_not_invented(self):
        r = self.extract(Client([page([line(ledger_account={})])]))
        self.assertFalse(r.complete)
        self.assertEqual(r.errors[0]['code'], 'REFERENCE_ID_INVALID')


if __name__ == '__main__':
    unittest.main()
