import unittest
from datetime import date
from decimal import Decimal

from opencell.integrations.pennylane.mapper import is_pca_candidate, map_documents, target_type
from opencell.integrations.pennylane.schemas import PennylaneDocument


class PennylaneMapperTests(unittest.TestCase):
    def test_maps_customer_invoice_to_fae_schema(self):
        frame, warnings = map_documents([PennylaneDocument(
            id="i1", document_type="customer_invoice", amount=Decimal("100"),
            raw={"customer_name": "Client test", "analytic_code": "AXE", "account_number": "706"},
        )], "FAE", closing_date=date(2026, 8, 31))
        self.assertEqual(frame.loc[0, "Client"], "Client test")
        self.assertEqual(frame.loc[0, "N° compte"], "706")
        self.assertFalse(warnings)

    def test_maps_supplier_invoice_to_fnp_and_filters_other_types(self):
        documents = [
            {"id": "f1", "type": "supplier_invoice", "amount": "20", "account": "601"},
            {"id": "c1", "type": "customer_invoice", "amount": "30"},
        ]
        frame, _ = map_documents(documents, "FNP")
        self.assertEqual(len(frame), 1)
        self.assertEqual(frame.loc[0, "N° compte"], "601")

    def test_invalid_amount_date_unknown_field_and_account_are_reported(self):
        frame, warnings = map_documents([{
            "id": "i2", "type": "customer_invoice", "amount": "abc",
            "date": "date-invalide", "account": "999", "unexpected": "x",
        }], "FAE", closing_date=date(2026, 8, 31), known_accounts={"706"})
        self.assertEqual(len(frame), 1)
        self.assertEqual(frame.loc[0, "Montant HT"], "abc")
        self.assertTrue(any("sans montant" in item for item in warnings))
        self.assertTrue(any("date invalide" in item for item in warnings))
        self.assertTrue(any("compte 999" in item for item in warnings))
        self.assertTrue(any("non mappés" in item for item in warnings))

    def test_empty_result_keeps_module_columns(self):
        frame, warnings = map_documents([], "PCA")
        self.assertIn("Montant HT", frame.columns)
        self.assertIn("Source", frame.columns)
        self.assertFalse(warnings)

    def test_unknown_type_is_not_mapped(self):
        self.assertIsNone(target_type({"type": "bank_transaction"}))
        frame, _ = map_documents([{"id": "x", "type": "bank_transaction", "amount": 1}], "CCA")
        self.assertTrue(frame.empty)

    def test_outgoing_and_generic_customer_invoice_types_map_to_fae(self):
        documents = [
            {"id": "out-1", "type": "outgoing_invoice", "amount": 10},
            {"id": "out-2", "type": "invoice", "customer_name": "Client A", "amount": 20},
        ]
        frame, _ = map_documents(documents, "FAE")
        self.assertEqual(len(frame), 2)

    def test_generic_invoice_uses_source_endpoint(self):
        frame, _ = map_documents([{
            "id": "out-3", "type": "invoice", "_pennylane_endpoint": "customer_documents", "amount": 10,
        }], "FAE")
        self.assertEqual(len(frame), 1)

    def test_endpoint_variants_are_normalized(self):
        self.assertEqual(target_type({"type": "unknown", "_pennylane_endpoint": "/customer_invoices"}), "FAE")
        self.assertEqual(target_type({"type": "unknown", "_pennylane_endpoint": "supplier_invoices"}), "FNP")

    def test_non_monthly_customer_invoice_is_pca(self):
        document = {
            "id": "pca-1", "type": "customer_invoice", "amount": 1200,
            "billing_mode": "annual", "_pennylane_endpoint": "customer_documents",
        }
        self.assertTrue(is_pca_candidate(document))
        frame, _ = map_documents([document], "PCA")
        self.assertEqual(len(frame), 1)

    def test_monthly_customer_invoice_stays_out_of_pca(self):
        document = {
            "id": "fae-1", "type": "customer_invoice", "amount": 100,
            "billing_frequency": "monthly", "_pennylane_endpoint": "customer_documents",
        }
        self.assertFalse(is_pca_candidate(document))
        frame, _ = map_documents([document], "PCA")
        self.assertTrue(frame.empty)


if __name__ == "__main__":
    unittest.main()
