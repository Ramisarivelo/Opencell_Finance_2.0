import copy
from datetime import date
import unittest
from unittest.mock import Mock

from opencell.integrations.pennylane.fae_closing import (
    closing_month_end, select_fae_closing, extract_fae_closing)
from opencell.integrations.pennylane.fae_ledger_extraction import FaeLedgerResult


def history(*dates):
    return FaeLedgerResult(complete=True, company_id='1',
        rows=[{'source': {'id': i, 'date': d}} for i, d in enumerate(dates)],
        scope={'source': '/ledger_entry_lines', 'journal': 'SIT', 'accounts': ['706', '44587'],
               'debit': '0', 'date_rule': 'end_of_month', 'period': 'all dates returned by API'})


class FaeClosingTests(unittest.TestCase):
    def test_exact_month_not_cumulative(self):
        h = history('2026-01-31', '2026-03-31', '2026-03-31', '2026-08-31')
        r = select_fae_closing(h, '2026-03')
        self.assertEqual(r.status, 'available')
        self.assertEqual(len(r.rows), 2)
        self.assertEqual(r.last_available_date, '2026-08-31')
        self.assertEqual(r.latest_on_or_before_closing, '2026-03-31')

    def test_future_not_available_no_automatic_copy(self):
        r = select_fae_closing(history('2026-03-31'), '2026-07')
        self.assertEqual(r.status, 'not_yet_available')
        self.assertEqual(r.rows, [])
        self.assertIn('31/03/2026', r.message)

    def test_hole_and_before_history_are_not_future(self):
        for month in ('2026-02', '2025-12'):
            r = select_fae_closing(history('2026-01-31', '2026-03-31'), month)
            self.assertEqual(r.status, 'no_lines_for_month')
            self.assertEqual(r.latest_on_or_before_closing, '2026-01-31' if month == '2026-02' else None)

    def test_empty_history_has_no_dmax(self):
        r = select_fae_closing(history(), '2026-08')
        self.assertEqual(r.status, 'no_history')
        self.assertIsNone(r.last_available_date)

    def test_partial_and_errors_hide_all_dates(self):
        for complete, errors in [(False, []), (True, [{'code': 'API_REQUEST_FAILED'}])]:
            h = history('2026-03-31')
            h.complete, h.errors = complete, errors
            r = select_fae_closing(h, '2026-08')
            self.assertEqual(r.status, 'technical_error')
            self.assertFalse(r.history_complete)
            self.assertIsNone(r.last_available_date)
            self.assertEqual(r.rows, [])

    def test_bounded_month_history_not_used_for_dmax(self):
        h = history('2026-03-31')
        h.scope['period'] = '2026-03 only'
        self.assertEqual(select_fae_closing(h, '2026-07').status, 'technical_error')

    def test_dmax_ignores_raw_unfiltered_dates(self):
        h = history('2026-03-31')
        h.raw_pages = [{'items': [{'date': '2030-12-31'}]}]
        self.assertEqual(select_fae_closing(h, '2026-07').last_available_date, '2026-03-31')

    def test_copy_and_warnings_preserved(self):
        h = history('2026-03-31')
        h.warnings = [{'code': 'BUSINESS_CLASSIFICATION_TO_VALIDATE'}]
        before = copy.deepcopy(h)
        r = select_fae_closing(h, '2026-03')
        self.assertIn('Réserves', r.message)
        r.rows[0]['source']['date'] = '2000-01-31'
        r.warnings.clear()
        self.assertEqual(h, before)

    def test_month_end_and_invalid_inputs(self):
        for value, expected in [('2024-02', '2024-02-29'), ('2026-02', '2026-02-28'),
                                ('2026-04-01', '2026-04-30'), (date(2026, 8, 1), '2026-08-31')]:
            self.assertEqual(closing_month_end(value).isoformat(), expected)
        for invalid in ['03/2026', '2026-13', '2026-02-30', None, 202608]:
            with self.assertRaises(ValueError):
                closing_month_end(invalid)

    def test_malformed_selected_dates_fail_closed(self):
        for value in ['2026-03-30', None, 'bad']:
            self.assertEqual(select_fae_closing(history(value), '2026-08').status, 'technical_error')

    def test_wrapper_reads_history_once_without_month_filter(self):
        extractor = Mock()
        extractor.extract.return_value = history('2026-03-31')
        h, r = extract_fae_closing(extractor, company_id='1', closing='2026-08')
        extractor.extract.assert_called_once_with(company_id='1')
        self.assertEqual(r.status, 'not_yet_available')
        extractor.reset_mock()
        with self.assertRaises(ValueError):
            extract_fae_closing(extractor, company_id='1', closing='invalid')
        extractor.extract.assert_not_called()
