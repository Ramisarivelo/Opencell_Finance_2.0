"""Regression tests for HTTP-200 truncation and complete month extraction."""
import sys
from pathlib import Path
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/powerbi'))
from queries import parse_execute_queries_rows
from complete_extraction import extract_complete

def payload(rows):return {'results':[{'tables':[{'rows':rows}]}]}
class FakeClient:
    def __init__(self,responses):self.responses=iter(responses);self.queries=[]
    def execute_query(self,dataset,query,workspace):
        self.queries.append(query)
        value=next(self.responses)
        if isinstance(value,Exception):raise value
        return value
class CompleteExtractionTests(unittest.TestCase):
    def test_nested_http200_error_is_rejected(self):
        for response in [{'error':{'message':'limit'}},{'results':[{'error':{'message':'limit'}}]},
                         {'results':[{'tables':[{'rows':[{'[x]':1}],'error':{'message':'limit'}}]}]}]:
            with self.assertRaises(RuntimeError):parse_execute_queries_rows(response)
    def test_months_are_disjoint_and_reconciled(self):
        summary={'[Rows]':2,'[InvoiceMax]':'2026-02-01','[PaidMax]':'2026-02-02'}
        client=FakeClient([payload([summary]),payload([{'[YM]':'2026-01','[Rows]':1},{'[YM]':'2026-02','[Rows]':1}]),
            payload([{'[Invoice ID]':'a'}]),payload([{'[Invoice ID]':'b'}]),payload([summary])])
        with patch('complete_extraction.time.sleep'):
            rows,manifest=extract_complete(client,'w','d',progress=lambda _:None)
        self.assertEqual(len(rows),2);self.assertTrue(manifest['counts_verified'])
        self.assertIn('DATE(2026,1,31)+1',client.queries[2]);self.assertIn('DATE(2026,2,1)',client.queries[3])
    def test_partial_month_is_split_without_dropping_rows(self):
        summary={'[Rows]':2}
        client=FakeClient([payload([summary]),payload([{'[YM]':'2026-01','[Rows]':2}]),
            {'results':[{'error':{'message':'byte limit'}}]},
            payload([{'[Rows]':1}]),payload([{'[Invoice ID]':'a'}]),
            payload([{'[Rows]':1}]),payload([{'[Invoice ID]':'b'}]),payload([summary])])
        with patch('complete_extraction.time.sleep'):
            rows,manifest=extract_complete(client,'w','d',progress=lambda _:None)
        self.assertEqual([r['Invoice ID'] for r in rows],['a','b'])
        self.assertEqual(len(manifest['partitions']),2)
    def test_transient_read_retried(self):
        summary={'[Rows]':1}
        client=FakeClient([RuntimeError('HTTP : 500'),payload([summary]),
            payload([{'[YM]':'2026-01','[Rows]':1}]),payload([{'[Invoice ID]':'a'}]),payload([summary])])
        with patch('complete_extraction.time.sleep'):
            rows,_=extract_complete(client,'w','d',progress=lambda _:None)
        self.assertEqual(len(rows),1)
    def test_missing_inventory_rows_rejected(self):
        client=FakeClient([payload([{'[Rows]':3}]),payload([{'[YM]':'2026-01','[Rows]':2}])])
        with patch('complete_extraction.time.sleep'),self.assertRaises(RuntimeError):extract_complete(client,'w','d')
    def test_changed_source_not_published(self):
        client=FakeClient([payload([{'[Rows]':1}]),payload([{'[YM]':'','[Rows]':1}]),payload([{'[Invoice ID]':'a'}]),payload([{'[Rows]':2}])])
        with patch('complete_extraction.time.sleep'),self.assertRaises(RuntimeError):extract_complete(client,'w','d',progress=lambda _:None)
if __name__=='__main__':unittest.main()
