import unittest
from datetime import date
from unittest.mock import Mock

from opencell.integrations.pennylane.extractor import PennylaneExtractor, filter_invoice_month
from opencell.integrations.pennylane.pca_loading import load_all_batches, map_lines


class PcaInvoiceMonthTests(unittest.TestCase):
    def test_number_month_exact_and_ambiguous_reported(self):
        numbers = ['OPEN_FR-202609-1017', 'OPEN_FR-F-202609-1018', 'OPEN_FR-202606-1017',
                   'OPEN_FR-202509-1017', '', 'OPEN_FR-202613-1017', 'X-202609-202608-1', 'X-2026090-1']
        rows = [{'id': str(i), 'invoice_number': n} for i, n in enumerate(numbers)]
        selected, report = filter_invoice_month(rows, '2026-09')
        self.assertEqual([r['id'] for r in selected], ['0', '1'])
        self.assertEqual(report['outside_month'], 2)
        self.assertEqual(len(report['unrecognized']), 4)
        self.assertEqual(filter_invoice_month([{'number': 'X-202609-1'}], '2026-09')[1]['retained'], 1)
        with self.assertRaises(ValueError):
            filter_invoice_month([], '2026-13')

    def test_only_selected_invoice_details_are_requested_and_rules_remain(self):
        client = Mock()
        client.settings.company_id = 'c'
        rows = [{'id': str(i), 'invoice_number': f'OPEN_FR-202608-{i}', 'date': '2026-08-01'} for i in range(100)]
        target = {'id': 'selected', 'invoice_number': 'OPEN_FR-F-202609-9999',
                  'date': '2026-08-31', 'customer_name': 'Client test', 'currency': 'EUR', 'categories': []}
        lines = [{'id': 'q', 'label': 'Licence | 01/09/2026 - 30/11/2026', 'amount_excl_tax': '3000', 'analytic_code': 'CODE'},
                 {'id': 'm', 'label': 'Licence | septembre', 'amount_excl_tax': '1000', 'analytic_code': 'CODE'}]
        def get(path, params=None):
            if path == '/me':
                return {'company': {'id': 'c'}}
            if path == '/customer_invoices':
                self.assertNotIn('filter', params)  # Le mois du numéro prime sur la date d'émission.
                return {'items': [target]} if params.get('cursor') else {'items': rows, 'next_cursor': 'next'}
            if path == '/customer_invoices/selected/invoice_lines':
                return {'items': lines}
            self.fail(f'Appel de détail inattendu : {path}')
        client.get.side_effect = get
        snapshot, _ = PennylaneExtractor(client).extract(customers_only=True,
            customer_invoice_number_month='2026-09', customer_invoice_start_date='2026-01-01',
            period_start='2026-09-01', period_end='2026-09-30')
        self.assertEqual([d.id for d in snapshot.documents], ['selected'])
        self.assertEqual(snapshot.raw_payload['invoice_number_filter']['examined'], 101)
        for detailed, state, progress in load_all_batches(client, snapshot.documents):
            pass
        self.assertEqual(progress['pending'], 0)
        frame, warnings, counts, audit = map_lines(detailed, date(2026, 9, 30))
        self.assertEqual(counts['eligible'], 1)
        self.assertEqual(counts['monthly_excluded'], 1)
        self.assertEqual(client.get.call_count, 4)  # Profil + 2 pages + 1 détail, pas 101 détails.
        self.assertEqual(frame.iloc[0]['Code analytique'], 'CODE')
