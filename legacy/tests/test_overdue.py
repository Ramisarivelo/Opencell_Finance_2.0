import unittest
from tempfile import TemporaryDirectory
from copy import deepcopy
from datetime import date
from io import BytesIO
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import patch
import openpyxl
from opencell.integrations.pennylane.overdue import *

class Client:
    def __init__(self):
        self.calls = []
        self.invoices = [dict(id=1, invoice_number='OPEN-1', date='2026-07-01', deadline='2026-08-01',
            paid=False, draft=False, currency='EUR', currency_amount='120',
            remaining_amount_with_tax='50', customer={'id': 3})]
        self.lines = [dict(id=10, currency_amount='60', currency_tax='10'),
                      dict(id=11, currency_amount='60', currency_tax='10')]
    def get_current_company(self): return SimpleNamespace(id=1, name='Test')
    def get(self, path, params=None):
        self.calls.append(path)
        if path == '/customers/3': return {'id': 3, 'name': 'Client'}
        items = self.invoices if path == '/customer_invoices' else self.lines
        return {'items': deepcopy(items), 'has_more': False, 'next_cursor': None}

class TestOverdue(unittest.TestCase):
    def extract(self, client=None):
        return extract_overdue(client or Client(), today=date(2026, 10, 8))
    def test_formula_due_date_delay_and_leap(self):
        self.assertEqual(expected_date('2026-08-01', date(2026,10,8)), date(2026,9,30))
        self.assertEqual(expected_date('2026-10-20', date(2026,10,8)), date(2026,12,19))
        self.assertEqual(expected_date('2024-01-30', days=30), date(2024,2,29))
        for days in (0, 30, 60, 90, 120):
            self.assertEqual(expected_date('2026-08-01', days=days), date(2026,8,1)+timedelta(days=days))
        for days in (-1, 1.5, True, '60', 10**12):
            with self.assertRaises(ValueError): expected_date('2026-08-01', days=days)
        with self.assertRaises(ValueError): expected_date(45600)
    def test_amounts_ids_balance_not_duplicated(self):
        s = self.extract()
        self.assertEqual(len(s['rows']),2)
        self.assertEqual(s['rows']['Base Amount Ex VAT'].sum(),100)
        self.assertEqual(s['balances']['Remaining Amount with VAT'].sum(),50)
        self.assertEqual(s['rows']['Invoice Line ID'].tolist(),['10','11'])
    def test_filter_before_detail(self):
        for change in [dict(paid=True),dict(deadline='2026-10-08'),dict(date='2026-10-09'),
                       dict(draft=True),dict(remaining_amount_with_tax='0'),dict(currency_amount='-120')]:
            c=Client(); c.invoices[0].update(change)
            self.assertTrue(self.extract(c)['rows'].empty)
            self.assertEqual(c.calls,['/customer_invoices'])
    def test_bad_amount_quarantine(self):
        c=Client(); c.lines[0]['currency_tax']=None
        s=self.extract(c)
        self.assertTrue(s['rows'].empty); self.assertEqual(len(s['audit']),1)
    def test_unknown_status(self):
        c=Client(); c.invoices[0]['paid']=None
        self.assertEqual(len(self.extract(c)['audit']),1)
    def test_manual_and_excel_export(self):
        s=self.extract(); f=s['rows'].copy(); f[EXPECTED]=date(2026,12,1)
        f=validate_edits(s['rows'],f)
        w=openpyxl.load_workbook(BytesIO(excel_export(f,s)))
        self.assertEqual(w['Overdue invoices']['H2'].value.date(),date(2026,12,1))
        self.assertEqual(w['Overdue invoices']['F2'].value.date(),date(2026,8,1))
    def test_edits_reject_inconsistent_invoice(self):
        s=self.extract(); f=s['rows'].copy(); f.loc[0,EXPECTED]=date(2026,12,1)
        with self.assertRaises(ValueError): validate_edits(s['rows'],f)
        f=s['rows'].copy(); f.loc[0,'Invoice ID']='other'
        with self.assertRaises(ValueError): validate_edits(s['rows'],f)
    def test_client_cache(self):
        c=Client(); second=deepcopy(c.invoices[0]); second['id']=2; c.invoices.append(second)
        self.extract(c)
        self.assertEqual(c.calls.count('/customers/3'),1)

    def test_duplicate_invoice_blocks(self):
        c=Client(); c.invoices*=2
        with self.assertRaises(ValueError): self.extract(c)
    def test_ui_initial(self):
        from streamlit.testing.v1 import AppTest
        app=AppTest.from_file(str(Path(__file__).resolve().parents[1]/'opencell/ui/pages/overdue.py')).run(timeout=20)
        self.assertFalse(app.exception)
        self.assertTrue(any(b.label=='Extraire depuis Pennylane' for b in app.button))
    def test_ui_extraction_and_rerun(self):
        from streamlit.testing.v1 import AppTest
        with TemporaryDirectory() as folder, patch('opencell.ui.overdue.history_path', return_value=Path(folder)/'history.sqlite3'), patch('opencell.ui.overdue.load_settings', return_value=SimpleNamespace(company_id='1', base_url='https://test.invalid', validate=lambda: None)), patch('opencell.ui.overdue.PennylaneClient'), patch('opencell.ui.overdue.extract_overdue', return_value=self.extract()):
            app=AppTest.from_file(str(Path(__file__).resolve().parents[1]/'opencell/ui/pages/overdue.py')).run(timeout=20)
            app.button(key='overdue_extract').click().run(timeout=20)
            self.assertFalse(app.exception)
            self.assertTrue(any(b.label=='Charger dans Power BI' for b in app.button))
            self.assertEqual(app.selectbox(key='overdue_delay_choice').value, '60 jours')
            original = app.session_state['overdue_frame'].copy()
            app.selectbox(key='overdue_delay_choice').select('30 jours').run(timeout=20)
            self.assertTrue(app.session_state['overdue_frame'].equals(original))
            for choice, days in [('30 jours', 30), ('90 jours', 90), ('Personnalisé', 120), ('60 jours', 60)]:
                app.selectbox(key='overdue_delay_choice').select(choice).run(timeout=20)
                app.button(key='overdue_formula').click().run(timeout=20)
                self.assertFalse(app.exception)
                frame = app.session_state['overdue_frame']
                self.assertEqual(frame[EXPECTED].tolist(), [date(2026,8,1)+timedelta(days=days)]*2)
                self.assertEqual(app.session_state['overdue_snapshot'][1]['formula_days'], days)
                app.run(timeout=20)
                self.assertTrue(app.session_state['overdue_frame'].equals(frame))
            app.button(key='overdue_extract').click().run(timeout=20)
            self.assertFalse(app.exception)
            self.assertTrue(any(b.label=='Extraire depuis Pennylane' for b in app.button))
    def test_no_closing_selector(self):
        from streamlit.testing.v1 import AppTest
        app=AppTest.from_file(str(Path(__file__).resolve().parents[1]/'opencell/ui/pages/overdue.py')).run(timeout=20)
        self.assertFalse(app.exception)
        self.assertFalse(any('clôture' in w.label.lower() for w in app.selectbox))

    def test_old_invoices_and_reference_day_boundaries(self):
        c=Client()
        c.invoices[0].update(date='2020-01-01', deadline='2020-02-01')
        s=self.extract(c)
        self.assertEqual(len(s['rows']),2)
        self.assertEqual(s['as_of_date'],'2026-10-08')
        self.assertEqual(s['rows']['Days past due'].iloc[0], (date(2026,10,8)-date(2020,2,1)).days)
        c.invoices[0].update(date='2026-10-01',deadline='2026-10-07')
        self.assertEqual(len(self.extract(c)['rows']),2)
        c.invoices[0]['deadline']='2026-10-08'
        self.assertTrue(self.extract(c)['rows'].empty)
        c.invoices[0]['deadline']='2026-10-09'
        self.assertTrue(self.extract(c)['rows'].empty)

    def test_api_filter_has_no_lower_date_bound(self):
        c=Client()
        with patch.object(c, 'get', wraps=c.get) as read:
            self.extract(c)
        params=next(call.kwargs.get('params', call.args[1] if len(call.args)>1 else None)
                    for call in read.call_args_list if call.args[0]=='/customer_invoices')
        dates=[f for f in json.loads(params['filter']) if f['field']=='date']
        self.assertEqual(dates,[{'field':'date','operator':'lteq','value':'2026-10-08'}])

    def test_reference_rollover_and_invalid_date(self):
        c=Client(); c.invoices[0].update(date='2026-12-01',deadline='2026-12-31')
        self.assertTrue(extract_overdue(c,today=date(2026,12,31))['rows'].empty)
        self.assertEqual(len(extract_overdue(c,today=date(2027,1,1))['rows']),2)
        with self.assertRaises(ValueError): extract_overdue(c,today='invalid')

if __name__=='__main__': unittest.main()
