import unittest
from decimal import Decimal
from datetime import date
from test_fae_ledger_view import history
from opencell.integrations.pennylane.fae_closing import select_fae_closing
from opencell.integrations.pennylane.fae_input import prepare_fae_input,generate_prepared_fae
from opencell.cutoff.journal import check_balance

class FaeInputTests(unittest.TestCase):
    def test_product_only_dates_client_tax_and_balanced_journal(self):
        h=history(); h.rows[0]['source']['label']='Support | 01/08/26 - 31/08/2026 | DEMOCLIENTAJ'
        h.rows[0]['destination_pl_labels']=['SUTST-FR-T01']
        r=select_fae_closing(h,'2026-03')
        frame,issues=prepare_fae_input(r)
        self.assertEqual(len(frame),1)
        self.assertEqual(frame.iloc[0]['Client'],'DEMOCLIENTAJ')
        self.assertEqual(frame.iloc[0]['Date début'],date(2026,8,1))
        self.assertEqual(frame.iloc[0]['TVA'],Decimal('20'))
        self.assertEqual(frame.iloc[0]['TTC'],Decimal('120'))
        computed,journal=generate_prepared_fae(frame,date(2026,8,31))
        self.assertEqual(set(journal['Numéro de compte']),{'706','4181','44587'})
        self.assertTrue(check_balance(journal)['equilibre'])
        self.assertTrue((journal['Libellé de ligne']==frame.iloc[0]['Libellé facture']).all())
        self.assertTrue((journal.loc[journal['Numéro de compte']!='4181','Famille de catégories']=='Destination P&L').all())
        self.assertTrue(journal.loc[journal['Numéro de compte']=='4181','Famille de catégories'].isna().all())

    def test_zero_excluded_and_missing_client_blocks(self):
        h=history(); h.rows[0]['source']['credit']='0'
        frame,issues=prepare_fae_input(select_fae_closing(h,'2026-03'))
        self.assertTrue(frame.empty)
        h.rows[0]['source']['credit']='100'
        frame,issues=prepare_fae_input(select_fae_closing(h,'2026-03'))
        with self.assertRaises(ValueError):generate_prepared_fae(frame,date(2026,8,31))
