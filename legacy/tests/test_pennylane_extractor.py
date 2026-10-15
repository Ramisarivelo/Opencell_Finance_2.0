import unittest
from unittest.mock import Mock

from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.extractor import PennylaneExtractor
from opencell.integrations.pennylane.schemas import validate_extraction


class PennylaneExtractorTests(unittest.TestCase):
    def settings(self):
        return load_settings(environ={"PENNYLANE_API_TOKEN": "t", "PENNYLANE_COMPANY_ID": "c"})

    def test_extracts_paginated_read_only_collections(self):
        client = Mock()
        client.settings = self.settings()
        client.get.side_effect = [
            {"company": {"id": "c", "name": "Test"}},
            {"data": [{"id": "j", "code": "OD", "name": "Opérations diverses"}]},
            {"data": [{"id": "a", "number": "4081", "name": "FNP"}]},
            {"data": [{"id": "i", "type": "supplier_invoice", "amount": "120,50", "date": "2026-08-31"}]},
            [],
        ]
        snapshot, issues = PennylaneExtractor(client).extract()
        self.assertEqual(len(snapshot.companies), 1)
        self.assertEqual(snapshot.documents[0].amount, 120.50)
        self.assertFalse(issues)
        self.assertEqual(client.get.call_count, 5)
        self.assertEqual(client.get.call_args_list[3].args[0], "/supplier_invoices")
        self.assertEqual(client.get.call_args_list[3].kwargs["params"], {"limit": 100})

    def test_pca_year_filter_sent_on_every_page_and_no_supplier_reads(self):
        import json
        client=Mock()
        client.settings=self.settings()
        client.get.side_effect=[{'company':{'id':'c'}},
            {'items':[{'id':'old','date':'2024-12-31'}, {'id':'first','date':'2025-01-01'}], 'next_cursor':'next'},
            {'items':[{'id':'future','date':'2026-08-01'},{'id':'undated'}]}]
        snapshot,issues=PennylaneExtractor(client).extract(
            period_start='2026-03-01',period_end='2026-03-31',
            customer_invoice_start_date='2025-01-01',customers_only=True)
        self.assertEqual([d.id for d in snapshot.documents],['first','future'])
        self.assertEqual(client.get.call_count,3)
        for call in client.get.call_args_list[1:]:
            self.assertEqual(call.args[0],'/customer_invoices')
            self.assertEqual(json.loads(call.kwargs['params']['filter']),
                [{'field':'date','operator':'gteq','value':'2025-01-01'}])
            self.assertNotIn('start_date',call.kwargs['params'])
        self.assertEqual(client.get.call_args_list[2].kwargs['params']['cursor'],'next')
        self.assertTrue(any(i.code=='INVOICE_YEAR_FILTER' for i in issues))

    def test_pagination_uses_next_cursor(self):
        client = Mock()
        client.settings = self.settings()
        client.get.side_effect = [
            {"company": {"id": "c"}},
            {"data": [{"id": "j1"}], "next_cursor": "p2"},
            {"data": [{"id": "j2"}]},
            [],
            [],
            [],
        ]
        snapshot, _ = PennylaneExtractor(client).extract()
        self.assertEqual([item.id for item in snapshot.journals], ["j1", "j2"])
        self.assertEqual(client.get.call_args_list[2].kwargs["params"]["cursor"], "p2")

    def test_config_metadata_and_raw_payload_are_preserved(self):
        client = Mock()
        client.settings = self.settings()
        client.get.side_effect = [
            {"company": {"id": "c", "name": "Test"}},
            {"data": [{"id": "j"}]}, {"data": [{"id": "a"}]},
            {"data": [{"id": "i", "type": "supplier_invoice"}]}, [],
        ]
        from opencell.integrations.pennylane.cutoff_config import CutoffPennylaneConfig
        config = CutoffPennylaneConfig("FNP", "c", "2026-08-31", search_start="2026-08-01", search_end="2026-08-31")
        snapshot, issues = PennylaneExtractor(client).extract(config=config)
        self.assertEqual(snapshot.module, "FNP")
        self.assertEqual(snapshot.period_start, "2026-08-01")
        self.assertEqual(snapshot.raw_payload["company"]["id"], "c")
        self.assertTrue(any(issue.code == "MODULE_FILTER_UNAVAILABLE" for issue in issues))
        self.assertEqual(len(snapshot.documents), 1)

    def test_validation_reports_duplicate_and_invalid_amount(self):
        snapshot, issues = validate_extraction({
            "companies": [{"id": "c"}, {"id": "c"}],
            "journals": [], "accounts": [],
            "documents": [{"id": "i", "amount": "abc"}],
        }, company_id="c")
        self.assertEqual(len(snapshot.documents), 1)
        self.assertEqual({issue.code for issue in issues}, {"DUPLICATE_ID", "INVALID_AMOUNT"})

    def test_missing_ids_are_reported(self):
        _, issues = validate_extraction({"companies": [{"name": "sans id"}]}, company_id="c")
        self.assertEqual(issues[0].code, "MISSING_ID")

    def test_generic_customer_endpoint_is_classified_as_fae(self):
        snapshot, issues = validate_extraction({
            "companies": [], "journals": [], "accounts": [],
            "documents": [{"id": "i", "_pennylane_endpoint": "customer_documents"}],
        }, company_id="c")
        self.assertFalse(issues)
        self.assertEqual(snapshot.documents[0].document_type, "customer_invoice")

    def test_extended_document_type_fields_are_preserved(self):
        snapshot, _ = validate_extraction({
            "companies": [], "journals": [], "accounts": [],
            "documents": [{"id": "i", "document_kind": "sales_invoice"}],
        }, company_id="c")
        self.assertEqual(snapshot.documents[0].document_type, "sales_invoice")


if __name__ == "__main__":
    unittest.main()
