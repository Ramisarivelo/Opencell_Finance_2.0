import copy
import json
import unittest
from test_fae_ledger_view import history
from opencell.integrations.pennylane.fae_draft import create_fae_draft, update_fae_draft
from opencell.integrations.pennylane.fae_draft_validation import validate_draft, export_work_package


class FaeDraftValidationTests(unittest.TestCase):
    def setup_draft(self):
        h=history()
        d=create_fae_draft(h,'2026-07')
        rows=copy.deepcopy(d.rows); rows[1]['Balance']='-20.10'
        return h,update_fae_draft(d,rows)

    def test_work_export_never_accounting(self):
        h,d=self.setup_draft()
        r=validate_draft(d,h)
        self.assertTrue(r['work_export_allowed'])
        self.assertFalse(r['journal_export_allowed'])
        self.assertEqual(r['signed_totals_by_account'],{'706':'-100.50','44587':'-20.10'})
        package=json.loads(export_work_package(d,h,r))
        self.assertFalse(package['accounting_validated'])
        self.assertIn('NOT_ACCOUNTING',package['kind'])
        self.assertFalse(d.validated)
        self.assertTrue(any(w['code']=='CATEGORY_MISSING' for w in r['warnings']))

    def test_existing_target_or_incomplete_blocks(self):
        for mode in ['existing','incomplete','company']:
            h,d=self.setup_draft()
            if mode=='existing':
                row=copy.deepcopy(h.rows[0]); row['source']['date']='2026-07-31'; h.rows.append(row)
            elif mode=='incomplete': h.complete=False
            else: h.company_id='other'
            r=validate_draft(d,h)
            self.assertFalse(r['work_export_allowed'])
            with self.assertRaises(ValueError): export_work_package(d,h,r)

    def test_invalid_values(self):
        for value in [None,'NaN','Infinity',True,'hello','1.234']:
            h,d=self.setup_draft(); d.rows[0]['Balance']=value
            r=validate_draft(d,h)
            self.assertFalse(r['work_export_allowed'])
            self.assertFalse(r['totals_complete'])

    def test_duplicate_canonical_amount(self):
        h,d=self.setup_draft()
        row=copy.deepcopy(d.rows[0]); row['Balance']='-100.500'
        d.rows.append(row)
        r=validate_draft(d,h)
        self.assertIn('DUPLICATE_ROW',[e['code'] for e in r['errors']])

    def test_stale_validation_and_source_change(self):
        h,d=self.setup_draft(); r=validate_draft(d,h)
        d.rows[0]['Balance']='100'
        with self.assertRaises(ValueError): export_work_package(d,h,r)
        r=validate_draft(d,h)
        h.rows[0]['invoice_label']='changed'
        with self.assertRaises(ValueError): export_work_package(d,h,r)

    def test_tampered_source_dates_schema(self):
        h,d=self.setup_draft()
        d.source_snapshot_json='{}'
        d.rows[0]['Date']='2026-03-31'
        d.rows[1]['Plan Item Number']='7069'
        r=validate_draft(d,h)
        codes={e['code'] for e in r['errors']}
        self.assertTrue({'SOURCE_ALTERED','WRONG_DATE','ACCOUNT_INVALID'} <= codes)

    def test_empty_blocks_and_pca_reserve_persists(self):
        h,d=self.setup_draft()
        d.rows=[]
        d.warnings.append({'code':'BUSINESS_CLASSIFICATION_TO_VALIDATE'})
        r=validate_draft(d,h)
        self.assertFalse(r['work_export_allowed'])
        self.assertIn('BUSINESS_CLASSIFICATION_TO_VALIDATE',[e['code'] for e in r['journal_blockers']])
