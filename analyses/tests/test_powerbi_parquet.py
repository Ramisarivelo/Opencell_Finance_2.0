import sys
import unittest
from pathlib import Path
from unittest.mock import patch
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.prediction.powerbi_history import prepare_powerbi_history
from src.powerbi.queries import parse_execute_queries_rows, validate_extracted_columns

class PowerBIParquetTests(unittest.TestCase):
    def test_execute_queries_keys_are_normalized(self):
        payload = {"results": [{"tables": [{"rows": [{"Fact_Revenue[TransType]": "Invoice"}]}]}]}
        self.assertEqual(parse_execute_queries_rows(payload), [{"TransType": "Invoice"}])

    def test_contract_reports_missing_columns(self):
        missing = validate_extracted_columns({"Invoice ID"}, require_audit=False)
        self.assertIn("Date paid", missing)

    def test_raw_snapshot_is_prepared_for_survival(self):
        base = {
            "Invoice ID": "I1", "Invoice Line ID": "L1", "End customer": "C",
            "Invoice date": "2026-01-01", "Date paid": "2026-01-10",
            "Due date": "2026-01-31", "Payment terms": "30 days",
            "Base Amount Ex VAT": 100, "Currency": "EUR", "Project": "P",
            "Revenue category": "Licensing", "Revenue sub-category": "S",
            "Payment status": "Paid", "Source": "Forecast", "Scenario": "Base case",
            "TransType": "Invoice", "Sales status": "new", "Deal status": "closed",
        }
        raw = pd.DataFrame([base, base.copy(), {**base, "Invoice ID": "I2", "Invoice Line ID": "L2", "Date paid": None, "Base Amount Ex VAT": 200}])
        with patch("pandas.read_parquet", return_value=raw):
            out = prepare_powerbi_history("Fact_Revenue.parquet", cutoff="2026-02-01")
        self.assertEqual(set(out["Invoice_ID"]), {"I1", "I2"})
        self.assertEqual(float(out.loc[out["Invoice_ID"] == "I1", "Amount"].iloc[0]), 100.0)
        self.assertEqual(int(out.loc[out["Invoice_ID"] == "I1", "Event"].iloc[0]), 1)
        self.assertEqual(int(out.loc[out["Invoice_ID"] == "I2", "Event"].iloc[0]), 0)

    def test_billable_customer_is_mapped_or_left_missing(self):
        base = {
            "Invoice ID": "I1", "Invoice Line ID": "L1", "End customer": "C",
            "Invoice date": "2026-01-01", "Date paid": "2026-01-10",
            "Due date": "2026-01-31", "Payment terms": "30 days",
            "Base Amount Ex VAT": 100, "Currency": "EUR", "Project": "P",
            "Revenue category": "Licensing", "Revenue sub-category": "S",
            "Payment status": "Paid", "Source": "Forecast", "Scenario": "Base case",
            "TransType": "Invoice", "Sales status": "new", "Deal status": "closed",
        }
        avec = pd.DataFrame([{**base, "Billable customer": "BC"}])
        with patch("pandas.read_parquet", return_value=avec):
            out = prepare_powerbi_history("Fact_Revenue.parquet", cutoff="2026-02-01")
        self.assertEqual(str(out["Billable_Customer"].iloc[0]), "BC")

        sans = pd.DataFrame([base])
        with patch("pandas.read_parquet", return_value=sans):
            out = prepare_powerbi_history("Fact_Revenue.parquet", cutoff="2026-02-01")
        self.assertIn("Billable_Customer", out.columns)
        self.assertTrue(out["Billable_Customer"].isna().all())

    def test_missing_required_source_column_is_reported(self):
        raw = pd.DataFrame([{"Invoice ID": "I1"}])
        with patch("pandas.read_parquet", return_value=raw):
            with self.assertRaises(ValueError) as ctx:
                prepare_powerbi_history("Fact_Revenue.parquet")
        self.assertIn("End customer", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
