from pathlib import Path
import unittest
from streamlit.testing.v1 import AppTest


class RepeatExtractionTests(unittest.TestCase):
    def test_extract_change_month_extract_again_without_reload(self):
        page = Path('opencell/ui/pages/cut_off.py').read_text(encoding='utf-8').rsplit('\nrender()', 1)[0]
        app = AppTest.from_string(page + '''
from types import SimpleNamespace
st.session_state.setdefault('closing_month', '2020-01')
st.session_state.setdefault('cutoff_closing_month', '2026-08')
st.session_state.setdefault('test_reads', 0)
settings = SimpleNamespace(company_id='company')
load_settings = lambda **kw: settings
class LocalClient:
    def __init__(self, *args, **kwargs): self.settings = settings
    def get(self, path, params=None):
        if path == '/me': return {'company': {'id': 'company'}}
        if path == '/customer_invoices':
            st.session_state['test_reads'] += 1
            return {'items': [{'id':'invoice', 'date':'2026-06-01', 'invoice_number':'OPEN_FR-202606-1',
                'customer_name':'Client', 'currency':'EUR', 'categories':[],
                'invoice_lines':[{'id':'line', 'label':'Licence | 01/06/2026 - 31/05/2027',
                                  'amount_excl_tax':'12000', 'analytic_code':'CODE'}]}]}
        raise AssertionError(path)
PennylaneClient = LocalClient
month = _closing_month()
year, number = parse_closing_month(month)
_render_pennylane_extract('PCA', closing_date_from_month(year, number))
''', default_timeout=30).run()
        self.assertFalse(app.exception)
        self.assertEqual(app.selectbox(key='cutoff_closing_month').value, '2026-08')
        app.button(key='pennylane_extract').click().run()
        self.assertFalse(app.exception)
        self.assertEqual(app.session_state['test_reads'], 1)
        self.assertFalse(app.button(key='pennylane_extract').disabled)
        self.assertEqual(len(app.session_state['cutoff_pca_rows']), 1)
        app.selectbox(key='cutoff_closing_month').set_value('2026-09').run()
        self.assertFalse(app.exception)
        self.assertFalse(app.button(key='pennylane_extract').disabled)
        self.assertNotIn('pca_loading_audit', app.session_state)
        self.assertIn('pca_details_cache', app.session_state)
        app.button(key='pennylane_extract').click().run()
        self.assertFalse(app.exception)
        self.assertEqual(app.session_state['test_reads'], 2)
        self.assertEqual(app.session_state['pca_loading_snapshot'].period_end, '2026-09-30')
        self.assertEqual(app.session_state['pca_reused_details'], 1)
        app.button(key='pennylane_extract').click().run()
        self.assertFalse(app.exception)
        self.assertEqual(app.session_state['test_reads'], 3)
        self.assertFalse(app.button(key='pennylane_extract').disabled)
