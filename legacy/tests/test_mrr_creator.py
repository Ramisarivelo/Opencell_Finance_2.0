import unittest

from opencell.billing.forecast_generator import generate_forecast
from opencell.billing.mrr_creator import build_reader, empty_grid
from opencell.billing.referential import Referential


class ManualMrrTests(unittest.TestCase):
    def valid_grid(self):
        frame = empty_grid()
        for index in frame.index:
            frame.loc[index, ["end_customer", "project_code", "project_name",
                              "revenue_subcategory", "deal_status"]] = [
                "Client A", "SUAAA-FR-X", "Projet A", "SaaS", "Backlog"]
            frame.loc[index, "Opening"] = 100
            frame.loc[index, "New"] = 25
        return frame

    def test_builds_reader_with_optional_wc(self):
        reader = build_reader(self.valid_grid())
        self.assertFalse(reader["errors"])
        self.assertEqual(set(reader["metadata"]["scenarios"]), {"BC", "MC"})
        self.assertTrue(any(i["code"] == "MISSING_SCENARIO" for i in reader["warnings"]))
        result = generate_forecast(reader, Referential(), closing="2026-01-01")
        self.assertTrue(result["metadata"]["complete"])
        self.assertFalse(result["forecast_wc"].shape[0])

    def test_rejects_missing_required_client(self):
        frame = self.valid_grid()
        frame.loc[0, "end_customer"] = ""
        reader = build_reader(frame)
        self.assertTrue(reader["errors"])
        self.assertIn("end_customer obligatoire", reader["errors"][0]["message"])

    def test_uses_movement_sign_and_calculates_closing(self):
        frame = self.valid_grid()
        frame.loc[0, ["Opening", "Churn", "Downsell", "Upsell", "New"]] = [100, 10, 5, 20, 5]
        reader = build_reader(frame)
        closing = reader["data"].query("source_block == 'Closing' and scenario == 'BC'")
        self.assertEqual(float(closing.iloc[0]["amount"]), 110.0)


if __name__ == "__main__":
    unittest.main()
