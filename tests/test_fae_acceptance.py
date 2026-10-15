"""Recette traversante simulée : extraction → clôture → brouillon → contrôles."""
import copy
import json
import unittest
from test_fae_ledger_extraction import Client, page, line
from opencell.integrations.pennylane.fae_ledger_extraction import FaeLedgerExtractor
from opencell.integrations.pennylane.fae_closing import select_fae_closing
from opencell.integrations.pennylane.fae_draft import create_fae_draft, update_fae_draft
from opencell.integrations.pennylane.fae_draft_validation import validate_draft, export_work_package
from opencell.ui.fae_ledger_view import business_table


class FaeAcceptanceTests(unittest.TestCase):
    def test_full_workflow_without_remote_write_or_source_mutation(self):
        cats=[{'id':50,'label':'A','category_group':{'id':40}},
              {'id':51,'label':'B','category_group':{'id':40}}]
        c=Client([page([line(date='2026-03-31',balance='-100.00',categories=cats)],True,'next'),
                  page([line(2,date='2026-03-31',ledger_account={'number':'44587'},balance='-20.00')])])
        h=FaeLedgerExtractor(c).extract(company_id='1')
        self.assertTrue(h.complete)
        original=copy.deepcopy(h)
        table=business_table(select_fae_closing(h,'2026-03'))
        self.assertEqual(len(table),2)
        self.assertEqual(table.iloc[0]['Category: Destination P&L'],'A ; B')
        d=create_fae_draft(h,'2026-07')
        rows=copy.deepcopy(d.rows); rows[0]['Invoice label']='Reprise revue'
        d=update_fae_draft(d,rows)
        r=validate_draft(d,h)
        payload=json.loads(export_work_package(d,h,r))
        self.assertEqual(r['signed_totals_by_account'],{'706':'-100.00','44587':'-20.00'})
        self.assertFalse(payload['accounting_validated'])
        self.assertFalse(r['journal_export_allowed'])
        self.assertEqual(h,original)
        self.assertFalse(any('customer_invoice' in p for p,_ in c.calls))
        # Client simulé expose seulement GET : toute écriture distante ferait échouer le test.
        self.assertEqual(len([p for p,_ in c.calls if p=='/ledger_entry_lines']),2)

    def test_partial_read_cannot_produce_closing_or_draft(self):
        c=Client([page([line()],True,'next'),RuntimeError('network')])
        h=FaeLedgerExtractor(c).extract(company_id='1')
        result=select_fae_closing(h,'2026-09')
        self.assertEqual(result.status,'technical_error')
        self.assertIsNone(result.last_available_date)
        self.assertTrue(business_table(result).empty)
        with self.assertRaises(ValueError): create_fae_draft(h,'2026-09')

    def test_refresh_reveals_target_and_blocks_previous_work_export(self):
        c=Client([page([line(date='2026-03-31',balance='-100')])])
        h=FaeLedgerExtractor(c).extract(company_id='1')
        d=create_fae_draft(h,'2026-07'); valid=validate_draft(d,h)
        c2=Client([page([line(date='2026-03-31',balance='-100'),line(2,date='2026-07-31',balance='-100')])])
        updated=FaeLedgerExtractor(c2).extract(company_id='1')
        with self.assertRaises(ValueError): export_work_package(d,updated,valid)
        self.assertEqual(select_fae_closing(updated,'2026-07').status,'available')
