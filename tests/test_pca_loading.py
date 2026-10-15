import unittest
from copy import deepcopy
from datetime import date
from decimal import Decimal
from opencell.integrations.pennylane.schemas import PennylaneDocument
from opencell.integrations.pennylane.pca_loading import load_batch, load_all_batches, map_lines, quarantine_table

LINE={'id':'L1','label':'Advanced Support | 01/01/2026 - 30/06/2026','amount_excl_tax':'18000'}
def doc(i='1',kind='customer_invoice',**raw):
    return PennylaneDocument(id=i,document_type=kind,raw={'currency':'EUR','customer_name':'Client test','categories':[],**raw})
class Client:
    def __init__(self,pages): self.pages=list(pages); self.calls=[]
    def get(self,path,params):
        self.calls.append((path,dict(params)))
        value=self.pages.pop(0)
        if isinstance(value,Exception): raise value
        return value
class LoadingTests(unittest.TestCase):
    def test_suppliers_never_requested_and_maileva(self):
        source=[doc('S','supplier_invoice'),doc(invoice_number='OPEN_FR-F-202607-1074',date='2026-07-30',customer_name='CLIENT DEMO')]
        before=deepcopy(source)
        client=Client([{'items':[LINE]}])
        enriched,state,progress=load_batch(client,source)
        self.assertEqual(client.calls[0][0],'/customer_invoices/1/invoice_lines')
        self.assertEqual(progress['customers'],1)
        frame,warnings,counts,audit=map_lines(enriched,date(2026,3,31))
        self.assertEqual(counts['eligible'],1)
        self.assertEqual(frame.iloc[0]['Montant HT'],Decimal('18000'))
        self.assertTrue(warnings)
        self.assertEqual(source,before)
    def test_list_and_resume_over_twenty(self):
        docs=[doc(str(i)) for i in range(25)]
        client=Client([[LINE] for _ in docs])
        out,state,p=load_batch(client,docs,max_requests=20)
        self.assertEqual(p['pending'],5)
        out,state,p=load_batch(client,docs,state,max_requests=20)
        self.assertEqual(p['pending'],0)
        self.assertEqual(len(client.calls),25)
    def test_pagination_resume(self):
        client=Client([{'items':[LINE],'next_cursor':'next'},{'items':[dict(LINE,id='L2')]}])
        out,state,p=load_batch(client,[doc()],max_requests=1)
        self.assertEqual(out,[])
        out,state,p=load_batch(client,[doc()],state,max_requests=1)
        self.assertEqual(len(out[0].raw['invoice_lines']),2)
        self.assertEqual(client.calls[1][1]['cursor'],'next')
    def test_error_preserves_pending(self):
        client=Client([RuntimeError('secret must not leak'),[LINE],[LINE]])
        docs=[doc('1'),doc('2')]
        out,state,p=load_batch(client,docs)
        self.assertEqual(p['pending'],2)
        self.assertNotIn('secret',str(state))
        out,state,p=load_batch(client,docs,state)
        self.assertEqual(p['pending'],0)
    def test_wrong_object_not_success(self):
        out,state,p=load_batch(Client([{'id':1}]),[doc()])
        self.assertEqual(p['pending'],1)
        self.assertTrue(state['invoices']['1']['error'])
    def test_invoice_total_not_inherited(self):
        d=doc(amount_excl_tax='99999',invoice_lines=[{'label':LINE['label']}])
        frame,warnings,counts,audit=map_lines([d])
        self.assertTrue(frame.empty)
        self.assertEqual(counts['quarantine'],1)
    def test_mixed_invoice(self):
        d=doc(invoice_lines=[LINE,{'label':'Support | août','amount_excl_tax':'10'}])
        frame,warnings,counts,audit=map_lines([d])
        self.assertEqual((counts['eligible'],counts['monthly_excluded']),(1,1))
    def test_repeated_cursor(self):
        client=Client([{'items':[LINE],'next_cursor':'x'},{'items':[LINE],'next_cursor':'x'}])
        out,state,p=load_batch(client,[doc()])
        self.assertEqual(p['pending'],1)
        self.assertEqual(out,[])

class ResolutionTests(unittest.TestCase):
    def test_maileva_reference_and_cache_across_batches(self):
        line = {'id': 'realistic-line', 'label': LINE['label'],
                'currency_amount_before_tax': '18000.00',
                'currency_amount': '21600.00', 'currency_tax': '3600.00'}
        docs = [doc(str(i), customer_name=None, customer={'id': 42, 'url': 'https://app.pennylane.com/api/external/v2/customers/42'},
                    invoice_number='OPEN_FR-F-202607-1074', date='2026-07-30') for i in (1, 2)]
        client = Client([[line], [line], {'id':42,'name':'CLIENT DEMO'}])
        out,state,p = load_batch(client,docs,max_requests=2)
        self.assertEqual(p['pending'],2)
        out,state,p = load_batch(client,docs,state,max_requests=1)
        self.assertEqual(p['pending'],0)
        self.assertEqual(sum(path == '/customers/42' for path,_ in client.calls),1)
        frame,warnings,counts,audit = map_lines(out,date(2026,3,31))
        self.assertEqual(counts['eligible'],2)
        self.assertEqual(set(frame['Client']),{'CLIENT DEMO'})
        self.assertEqual(set(frame['Montant HT']),{Decimal('18000')})
        self.assertTrue(any('après la clôture' in w for w in warnings))

    def test_maileva_calculation_journal_and_excel(self):
        from io import BytesIO
        import openpyxl
        from opencell.cutoff.pca import apply_pca
        from opencell.cutoff.pca_validation import validate_pca
        from opencell.cutoff.pca_journal import build_pca_journal, check_balance
        from opencell.export.excel import export_pca
        closing=date(2026,3,31)
        source=doc(invoice_number='OPEN_FR-F-202607-1074', date='2026-07-30',
                   customer_name=None, customer={'id':42})
        line={'label':LINE['label'],'currency_amount_before_tax':'18000',
              'currency_amount':'21600','currency_tax':'3600'}
        out,state,progress=load_batch(Client([[line],{'id':42,'name':'CLIENT DEMO'}]),[source])
        frame,warnings,counts,audit=map_lines(out,closing)
        from opencell.cutoff.schema import empty_pca_frame
        # Même projection que la grille Streamlit avant calcul/export.
        computed=apply_pca(frame.reindex(columns=empty_pca_frame().columns),closing)
        self.assertEqual(computed.iloc[0]['Jours'],181)
        self.assertEqual(computed.iloc[0]['CA P/L'],Decimal('8950.28'))
        self.assertEqual(computed.iloc[0]['PCA bilan'],Decimal('9049.72'))
        validation=validate_pca(computed,closing)
        self.assertFalse(validation.has_blocking)
        journal=build_pca_journal(computed,closing,validation)
        self.assertEqual(check_balance(journal)['ecart'],0)
        content=export_pca(computed,journal,sheets='both')
        book=openpyxl.load_workbook(BytesIO(content))
        self.assertIn('PCA_Ecriture',book.sheetnames)
        book.close()
        self.assertTrue(warnings)  # Émission postérieure : validation métier indispensable.

    def test_customer_error_retry(self):
        docs=[doc(customer_name=None,customer={'id':42},invoice_lines=[LINE])]
        client=Client([RuntimeError('secret'),{'id':42,'name':'CLIENT DEMO'}])
        out,state,p=load_batch(client,docs)
        self.assertEqual(p['pending'],1)
        self.assertNotIn('secret',str(state))
        out,state,p=load_batch(client,docs,state)
        self.assertEqual(p['pending'],0)
        self.assertEqual(map_lines(out)[2]['eligible'],1)

    def test_unresolved_client_never_becomes_identifier(self):
        docs=[doc(customer_name=None,customer={'id':42},invoice_lines=[LINE])]
        out,state,p=load_batch(Client([{'id':42,'name':''}]),docs)
        table=quarantine_table(map_lines(out)[3])
        self.assertIn('Nom client non résolu',table.iloc[0]['Motif'])

    def test_invalid_amounts_and_currency_quarantined(self):
        variants=[{'amount':'21600'}, {'raw_currency_unit_price':'3000'},
                  {'currency_amount_before_tax':'NaN'},
                  {'currency_amount_before_tax':'18000','currency':'USD'},
                  {'currency_amount_before_tax':'18000','currency_amount':'21600','currency_tax':'0'},
                  {'currency_amount_before_tax':'18000','amount_excl_tax':'999'},
                  {'currency_amount_before_tax':'18000','currency':'?'}]
        for values in variants:
            with self.subTest(values=values):
                d=doc(amount_excl_tax='18000',invoice_lines=[{'label':LINE['label'],**values}])
                frame,warnings,counts,audit=map_lines([d])
                self.assertTrue(frame.empty)
                self.assertEqual(counts['quarantine'],1)
                self.assertTrue(quarantine_table(audit).iloc[0]['Motif'])

    def test_missing_currency_not_defaulted_from_dataclass(self):
        d=doc(currency=None,invoice_lines=[LINE])
        self.assertEqual(map_lines([d])[2]['quarantine'],1)


class AutomaticLoadingTests(unittest.TestCase):
    def test_one_action_loads_331_invoices(self):
        docs=[doc(str(i)) for i in range(331)]
        client=Client([[LINE] for _ in docs])
        batches=list(load_all_batches(client,docs))
        out,state,progress=batches[-1]
        self.assertEqual(len(batches),17)
        self.assertEqual(progress['pending'],0)
        self.assertEqual(len(out),331)
        self.assertEqual(len(client.calls),331)
        self.assertEqual(progress['total_requests'],331)

    def test_stops_on_error_and_can_resume(self):
        docs=[doc(str(i)) for i in range(3)]
        client=Client([[LINE],RuntimeError('failure'),[LINE],[LINE]])
        batches=list(load_all_batches(client,docs,max_requests=1))
        self.assertEqual(len(batches),2)
        self.assertEqual(len(client.calls),2)
        self.assertTrue(batches[-1][2]['stopped_reason'])
        resumed=list(load_all_batches(client,docs,batches[-1][1]))
        self.assertEqual(resumed[-1][2]['pending'],0)
        self.assertEqual(len(client.calls),4)

    def test_single_invoice_multiple_pages_is_progress(self):
        client=Client([{'items':[LINE],'next_cursor':'a'},[dict(LINE,id='L2')]])
        batches=list(load_all_batches(client,[doc()],max_requests=1))
        self.assertEqual(len(batches),2)
        self.assertEqual(len(batches[-1][0][0].raw['invoice_lines']),2)

    def test_no_progress_stops(self):
        client=Client([])
        batches=list(load_all_batches(client,[doc()],max_requests=0))
        self.assertEqual(len(batches),1)
        self.assertIn('aucun progrès',batches[0][2]['stopped_reason'])
        self.assertEqual(client.calls,[])

    def test_empty_source_finishes(self):
        batches=list(load_all_batches(Client([]),[]))
        self.assertEqual(len(batches),1)
        self.assertEqual(batches[0][2]['pending'],0)



class AnalyticLoadingTests(unittest.TestCase):
    def test_category_reference_cache_and_budget(self):
        docs=[doc(str(i),categories={'url':'ignored'},invoice_lines=[LINE]) for i in (1,2)]
        class RoutedClient:
            def __init__(self): self.calls=[]
            def get(self,path,params):
                self.calls.append(path)
                if path.endswith('/categories'):
                    return {'items':[{'id':7,'weight':'1'}]}
                if path=='/categories/7':
                    return {'id':7,'label':'FR-SUPPORT','category_group':{'id':9}}
                if path=='/category_groups/9':
                    return {'id':9,'label':'P&L'}
                raise AssertionError(path)
        client=RoutedClient()
        batches=list(load_all_batches(client,docs,max_requests=1))
        rows,warnings,counts,audit=map_lines(batches[-1][0])
        self.assertEqual(set(rows['Code analytique']),{'FR-SUPPORT'})
        self.assertEqual(client.calls.count('/categories/7'),1)
        self.assertEqual(client.calls.count('/category_groups/9'),1)
        self.assertNotIn('category_group',rows.columns)
        self.assertEqual(batches[-1][2]['pending'],0)

    def test_line_code_overrides_invoice_code(self):
        d=doc(invoice_lines=[dict(LINE,analytic={'code':'LINE-CODE'})],categories=[])
        out,state,p=load_batch(Client([]),[d])
        self.assertEqual(map_lines(out)[0].iloc[0]['Code analytique'],'LINE-CODE')

    def test_invoice_categories_pagination(self):
        docs=[doc(categories=None,invoice_lines=[LINE])]
        other={'id':1,'label':'OTHER','category_group':{'label':'Region'},'weight':'1'}
        pnl={'id':2,'label':'PCA-CODE','category_group':{'label':'Destination P&L'},'weight':'1'}
        client=Client([{'items':[other],'next_cursor':'x'},{'items':[pnl]}])
        batches=list(load_all_batches(client,docs,max_requests=1))
        self.assertEqual(map_lines(batches[-1][0])[0].iloc[0]['Code analytique'],'PCA-CODE')
        self.assertEqual(client.calls[1][1]['cursor'],'x')

    def test_multiple_or_partial_never_choose_first(self):
        category={'id':1,'label':'A','category_group':{'label':'P&L'},'weight':'.5'}
        for categories in ([category],[category,dict(category,id=2,label='B')]):
            with self.subTest(categories=categories):
                out,_,_=load_batch(Client([]),[doc(categories=categories,invoice_lines=[LINE])])
                rows,warnings,_,_=map_lines(out)
                self.assertEqual(rows.iloc[0]['Code analytique'],'')
                self.assertTrue(warnings)

    def test_analytic_error_nonblocking_and_explicit(self):
        out,state,p=load_batch(Client([RuntimeError('secret')]),[doc(categories=None,invoice_lines=[LINE])])
        rows,warnings,_,_=map_lines(out)
        self.assertEqual(p['pending'],0)
        self.assertEqual(len(rows),1)
        self.assertIn('Analytique non récupéré',warnings[0])
        self.assertNotIn('secret',str(warnings))


class RealAnalyticShapeTests(unittest.TestCase):
    def test_maileva_empty_categories_reported_not_invented(self):
        d=doc(invoice_number='OPEN_FR-F-202607-1074',customer_name='CLIENT DEMO',categories=None,invoice_lines=[LINE])
        out,_,_=load_batch(Client([{'items':[],'has_more':False,'next_cursor':None}]),[d])
        frame,warnings,counts,audit=map_lines(out)
        self.assertEqual(frame.iloc[0]['Code analytique'],'')
        self.assertEqual(counts['eligible'],1)
        self.assertIn('Aucune affectation',audit['analytic_issues'][0]['Motif'])

    def test_partial_reference_does_not_erase_category_details(self):
        d=doc(invoice_lines=[LINE],categories=[{'category_id':7,'weight':'1'}])
        client=Client([{'id':7,'label':'SUTST-FR-T11','category_group':{'id':9,'label':'P&L'}}])
        out,_,_=load_batch(client,[d])
        self.assertEqual(map_lines(out)[0].iloc[0]['Code analytique'],'SUTST-FR-T11')
        self.assertEqual(len(client.calls),1)

    def test_null_reference_code_does_not_override_detail(self):
        d=doc(invoice_lines=[LINE],categories=[{'id':7,'analytical_code':None,'category_group':{'id':9},'weight':'1'}])
        out,_,_=load_batch(Client([{'id':7,'label':'SUTST-FR-T05','category_group':{'id':9,'label':'P&L'}}]),[d])
        self.assertEqual(map_lines(out)[0].iloc[0]['Code analytique'],'SUTST-FR-T05')


class CategoryLabelContractTests(unittest.TestCase):
    def test_label_wins_over_technical_code_without_amount_duplication(self):
        categories=[{'id':1,'label':'SUTST-FR-T11','analytical_code':'TECH-001',
                     'category_group':{'label':'Destination P&L'},'weight':'1'},
                    {'id':2,'label':'France','analytical_code':'FR',
                     'category_group':{'label':'Pays'},'weight':'1'}]
        out,_,_=load_batch(Client([]),[doc(categories=categories,invoice_lines=[LINE])])
        frame,_,counts,_=map_lines(out)
        self.assertEqual(frame.iloc[0]['Code analytique'],'SUTST-FR-T11')
        self.assertEqual(len(frame),1)
        self.assertEqual(frame['Montant HT'].sum(),Decimal('18000'))

    def test_missing_label_not_replaced_by_technical_code(self):
        category={'label':'','analytical_code':'TECH-001','category_group':{'label':'Destination P&L'}}
        out,_,_=load_batch(Client([]),[doc(categories=[category],invoice_lines=[LINE])])
        frame,warnings,_,_=map_lines(out)
        self.assertEqual(frame.iloc[0]['Code analytique'],'')
        self.assertTrue(warnings)

    def test_reference_endpoint_returns_label_with_null_technical_code(self):
        d=doc(categories=None,invoice_lines=[LINE])
        client=Client([{'items':[{'id':7,'weight':'1'}]},
                       {'id':7,'label':'SUTST-FR-T15','analytical_code':None,'category_group':{'id':9}},
                       {'id':9,'label':'Destination P&L'}])
        batches=list(load_all_batches(client,[d],max_requests=1))
        frame,_,_,_=map_lines(batches[-1][0])
        self.assertEqual(frame.iloc[0]['Code analytique'],'SUTST-FR-T15')
        self.assertEqual(len(client.calls),3)

class SingleClickUiFlowTests(unittest.TestCase):
    def test_single_click_loads_grid_and_collapses_quarantine(self):
        # Exécute les fonctions UI réelles avec Streamlit/API simulés, sans serveur.
        import ast
        from pathlib import Path
        from unittest.mock import MagicMock
        from types import SimpleNamespace
        from contextlib import nullcontext
        from collections import Counter
        import pandas as pd
        from opencell.cutoff.schema import empty_pca_frame
        tree=ast.parse(Path('opencell/ui/pages/cut_off.py').read_text(encoding='utf-8'))
        selected=[node for node in tree.body if isinstance(node,ast.FunctionDef)
                  and node.name in {'_render_pca_loading_report','_render_pennylane_extract'}]
        st=MagicMock()
        st.session_state={}
        st.button.side_effect=lambda *args,**kwargs: kwargs.get('key')=='pennylane_extract'
        class Rerun(BaseException): pass
        st.rerun.side_effect=Rerun
        docs=[doc(str(i),date='2026-01-01',categories=[{'label':'PCA-TEST','category_group':{'label':'P&L'},'weight':'1'}]) for i in range(331)]
        client=Client([[LINE] for _ in range(330)]+[[{'label':LINE['label']}]])
        snapshot=SimpleNamespace(documents=docs,issues=[],raw_payload={})
        extractor=MagicMock()
        extractor.extract.return_value=(snapshot,[])
        env={'st':st,'pd':pd,'Counter':Counter,'quarantine_table':quarantine_table,
             'load_all_batches':load_all_batches,'map_lines':map_lines,
             'load_settings':lambda **kwargs: SimpleNamespace(company_id='1'),
             'PennylaneClient':lambda *args,**kwargs:client,
             'PennylaneExtractor':lambda *args:extractor,'target_type':lambda doc:'PCA',
             'timed_processing':lambda *args:nullcontext(), 'render_processing_time':lambda *args:None,
             **{name:empty_pca_frame for name in ('empty_fae_frame','empty_pca_frame','empty_aae_frame','empty_cca_frame','empty_fnp_frame')}}
        exec(compile(ast.Module(body=selected,type_ignores=[]),'<actual UI functions>','exec'),env)
        with self.assertRaises(Rerun):
            env['_render_pennylane_extract']('PCA',date(2026,3,31))
        self.assertIsNone(extractor.extract.call_args.kwargs["customer_invoice_number_month"])
        self.assertEqual(len(client.calls),331)
        self.assertEqual(len(st.session_state['cutoff_pca_rows']),330)
        self.assertEqual(set(st.session_state['cutoff_pca_rows']['Code analytique']),{'PCA-TEST'})
        self.assertFalse(st.session_state['pca_loading_pending'])
        self.assertEqual(len(st.session_state['pca_loading_audit']['quarantine']),1)
        quarantine_calls=[c for c in st.expander.call_args_list if 'Quarantaine' in c.args[0]]
        self.assertEqual(len(quarantine_calls),1)
        self.assertFalse(quarantine_calls[0].kwargs['expanded'])
        self.assertFalse(any(c.kwargs.get('key')=='pca_resume' for c in st.button.call_args_list))
        st.error.assert_not_called()

if __name__=='__main__': unittest.main()
