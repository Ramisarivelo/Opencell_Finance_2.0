import unittest
from unittest.mock import Mock
from tempfile import TemporaryDirectory
from pathlib import Path
from datetime import date
from copy import deepcopy

import pandas as pd
from opencell.integrations.pennylane.auth import PennylaneSettings
from opencell.integrations.pennylane.errors import PennylaneAPIError
from opencell.integrations.pennylane.pca_publishing import plan, PcaPublisher, all_pages


def journal():
    return pd.DataFrame([
        {'Date':date(2026,8,31),'Code journal':'SIT','Numéro de compte':'706','Libellé de ligne':'Facture A',
         'Débit':100,'Crédit':None,'Famille de catégories':'Destination P&L','Catégorie':'CODE'},
        {'Date':date(2026,8,31),'Code journal':'SIT','Numéro de compte':'4871','Libellé de ligne':'Facture A',
         'Débit':None,'Crédit':100,'Famille de catégories':'','Catégorie':''}])


def refs():
    return {'company_id':'1','company_name':'Test','journals':[{'id':10,'code':'SIT'}],
            'accounts':[{'id':20,'number':'706'},{'id':21,'number':'4871'}],
            'categories':{('Destination P&L','CODE'):[30]}}


def prepared(frame=None):
    return plan(journal() if frame is None else frame,date(2026,8,31),refs(),10,{'706':'20','4871':'21'})


class Client:
    settings=PennylaneSettings(api_token='test',company_id='1',read_only=False,dry_run=False)
    def __init__(self): self.posts=0; self.puts=0; self.fail_category=False; self.fail_post=False; self.existing=False
    def get_current_company(self): return type('Company',(),{'id':'1','name':'Test'})()
    def get(self,path,params=None):
        if path=='/ledger_entries':
            items=[{'piece_number':'OPENCELL-PCA-2026-08'}] if self.existing else []
        elif path=='/ledger_entries/100': return {'date':'2026-08-31','journal':{'id':10}}
        elif path=='/ledger_entries/100/ledger_entry_lines':
            items=[{**line,'id':i+101} for i,line in enumerate(prepared()['payload']['ledger_entry_lines'])][::-1]
        elif path=='/ledger_entry_lines/101/categories': items=[{'id':30,'weight':'1'}]
        else: raise AssertionError(path)
        return {'items':items,'has_more':False,'next_cursor':None}
    def post(self,path,json):
        self.posts+=1
        if self.fail_post: raise PennylaneAPIError('Délai réseau')
        assert path=='/ledger_entries' and 'ledger_entry_lines' in json and 'lines' not in json
        return {'id':100}
    def request(self,method,path,json,for_write):
        assert method=='PUT' and path=='/ledger_entry_lines/101/categories' and json==[{'id':30,'weight':'1'}]
        self.puts+=1
        if self.fail_category: raise PennylaneAPIError('Catégorie indisponible',status_code=503)


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.directory=TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.path=Path(self.directory.name)/'pca.sqlite3'; self.client=Client()
    def send(self,p=None,approved=True): return PcaPublisher(self.client,self.path).publish(p or prepared(),approved=approved)
    def test_api_contract_end_of_month_and_analytics(self):
        p=prepared(); self.assertEqual(p['payload']['date'],'2026-08-31')
        self.assertEqual(p['payload']['ledger_entry_lines'][0]['debit'],'100.00')
        self.assertEqual(self.send()['remote_id'],'100'); self.assertEqual(self.client.puts,1)
    def test_duplicate_after_restart_no_second_post(self):
        self.send(); self.assertEqual(self.send()['status'],'already_published'); self.assertEqual(self.client.posts,1)
    def test_resume_categories_without_recreating(self):
        self.client.fail_category=True
        with self.assertRaisesRegex(ValueError,'100 déjà créée'): self.send()
        self.client.fail_category=False; self.assertEqual(self.send()['status'],'published'); self.assertEqual(self.client.posts,1)
    def test_network_ambiguity_never_reposts(self):
        self.client.fail_post=True
        with self.assertRaises(PennylaneAPIError): self.send()
        with self.assertRaisesRegex(ValueError,'incertain'): self.send()
        self.assertEqual(self.client.posts,1)
    def test_changed_content_blocks_second_publication(self):
        self.send(); p=prepared(); p['payload']['label']='Changed'
        with self.assertRaisesRegex(ValueError,'différente'): self.send(p)
        self.assertEqual(self.client.posts,1)
    def test_remote_duplicate(self):
        self.client.existing=True
        with self.assertRaisesRegex(ValueError,'existe déjà'): self.send()
        self.assertEqual(self.client.posts,0)
    def test_company_change_prevents_post(self):
        self.client.get_current_company=lambda: type('Company',(),{'id':'2'})()
        with self.assertRaisesRegex(ValueError,'Société différente'): self.send()
        self.assertEqual(self.client.posts,0)
    def test_reference_loading_does_not_read_invoices(self):
        from opencell.integrations.pennylane.pca_publishing import references
        c=Mock(); c.get_current_company.return_value=type('Company',(),{'id':'1','name':'Test'})()
        pages={'/journals':[{'id':10,'code':'SIT'}],'/ledger_accounts':[{'id':20,'number':'706'}],
               '/category_groups':[{'id':40,'label':'Destination P&L'}],
               '/categories':[{'id':30,'label':'CODE','category_group':{'id':40}}]}
        c.get.side_effect=lambda path,params: {'items':pages[path],'has_more':False,'next_cursor':None}
        r=references(c)
        self.assertEqual(r['categories'][('Destination P&L','CODE')],[30])
        self.assertEqual(c.get.call_count,4)
        c.post.assert_not_called()
    def test_confirmation_required(self):
        with self.assertRaises(PermissionError): self.send(approved=False)
        self.assertEqual(self.client.posts,0)
    def test_bad_dates_balance_amounts_categories(self):
        for column,value in [('Date',date(2026,8,1)),('Débit',99),('Débit',float('inf')),('Catégorie','UNKNOWN'),('Code journal','VT')]:
            frame=journal(); frame.loc[0,column]=value
            with self.subTest(column=column,value=value), self.assertRaises(ValueError): prepared(frame)
    def test_duplicate_signatures_different_categories_fail_before_post(self):
        frame=journal(); frame=pd.concat([frame,frame],ignore_index=True); frame.loc[2,'Catégorie']=''
        with self.assertRaisesRegex(ValueError,'identiques'): prepared(frame)
    def test_read_only_and_production_default_block(self):
        for settings in (PennylaneSettings(api_token='test',company_id='1'),
                         PennylaneSettings(api_token='test',company_id='1',environment='production',read_only=False,dry_run=False)):
            self.client.settings=settings
            with self.assertRaises(PermissionError): self.send()
        PennylaneSettings(api_token='test',company_id='1',environment='production',read_only=False,dry_run=False,allow_production_writes=True).validate(for_write=True)
    def test_incomplete_pagination_rejected(self):
        client=Mock(); client.get.return_value={'items':[],'has_more':True,'next_cursor':None}
        with self.assertRaisesRegex(ValueError,'incomplète'): all_pages(client,'/journals')


class PublicationUiTests(unittest.TestCase):
    def test_imported_journal_without_extraction_can_publish(self):
        import os
        from unittest.mock import patch
        from streamlit.testing.v1 import AppTest
        source = """
import streamlit as st
from datetime import date
from test_pca_publishing import journal
from opencell.ui.pca_publish import render_pca_publish
st.session_state['cutoff_pca_journal']=journal()
st.session_state['cutoff_pca_export_allowed']=True
render_pca_publish(date(2026,8,31))
"""
        client=Client()
        with TemporaryDirectory() as directory, patch.dict(os.environ,{'OPENCELL_PUBLICATION_DIR':directory}), patch(
            'opencell.ui.pca_publish.load_settings',return_value=client.settings), patch(
            'opencell.ui.pca_publish.PennylaneClient',return_value=client), patch(
            'opencell.ui.pca_publish.references',return_value=refs()):
            app=AppTest.from_string(source).run()
            self.assertFalse(app.exception)
            app.button(key='pca_publish_prepare').click().run()
            self.assertFalse(app.exception)
            self.assertTrue(app.button(key='pennylane_publish_PCA').disabled)
            app.checkbox[0].check().run()
            app.button(key='pennylane_publish_PCA').click().run()
            self.assertFalse(app.exception)
            self.assertFalse(app.error)
            self.assertEqual(client.posts,1)
            self.assertTrue(app.success)
            app.button(key='pennylane_publish_PCA').click().run()
            self.assertEqual(client.posts,1)
