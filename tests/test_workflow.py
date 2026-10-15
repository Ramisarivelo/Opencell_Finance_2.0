import sys
from pathlib import Path
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from opencell.billing.workflow import issue_table, safe_csv
from opencell.billing.powerbi_payments import parse_response


class WorkflowRegressionTests(unittest.TestCase):
    def setUp(self):
        # Les tests de configuration ne doivent jamais lire le .env réel du poste.
        isolated = {"OPENCELL_CONFIG_FILE": str(Path(__file__).resolve().parent / "absent.env")}
        for key in ("TENANT_ID", "CLIENT_ID", "CLIENT_SECRET", "POWERBI_WORKSPACE_ID", "POWERBI_DATASET_ID"):
            isolated[key] = ""
        environment = patch.dict("os.environ", isolated)
        environment.start()
        self.addCleanup(environment.stop)

    def test_issue_table_exposes_sheet_and_source(self):
        table = issue_table([{"code": "INVALID_DATE", "message": "Date invalide",
                              "sheet": "2608_BaseCase", "row": 17, "cell": "J17"}])
        self.assertEqual(table.loc[0, "Feuille"], "2608_BaseCase")
        self.assertEqual(table.loc[0, "Source"], "2608_BaseCase!J17")


    def test_powerbi_payment_aggregate_response_is_parsed(self):
        payload = {"results": [{"tables": [{"rows": [
            {"[Customer]": "Client A", "[Count]": 2, "[TotalDays]": 61},
            {"[Customer]": "Client B", "[Count]": 1, "[TotalDays]": 10},
        ]}]}]}
        result = parse_response(payload)
        self.assertEqual(result["lookup"]["client a"], 31)
        self.assertEqual(result["global_days"], 24)

    def test_powerbi_404_explains_workspace_access_block(self):
        from unittest.mock import patch, Mock
        from opencell.billing.powerbi_payments import fetch_live
        config = {k: "00000000-0000-0000-0000-000000000000"
                  for k in ("TENANT_ID", "CLIENT_ID", "POWERBI_WORKSPACE_ID", "POWERBI_DATASET_ID")}
        config["CLIENT_SECRET"] = "secret"
        token = {"access_token": "token"}
        response = Mock(ok=False, status_code=404)
        with patch("opencell.billing.powerbi_payments.msal.ConfidentialClientApplication") as msal_app, \
             patch("opencell.billing.powerbi_payments.requests.post", return_value=response):
            msal_app.return_value.acquire_token_for_client.return_value = token
            with self.assertRaisesRegex(ValueError, "espace de travail ou jeu de données introuvable"):
                fetch_live(config)

    def test_workspace_identity_id_is_used_as_workspace(self):
        from opencell.billing.powerbi_payments import configuration
        config = configuration()
        self.assertEqual(config["POWERBI_WORKSPACE_ID"], "b5a8a660-6695-4cb1-a99b-45c829ed8541")

    def test_workspace_id_pasted_from_app_id_is_corrected(self):
        from unittest.mock import patch
        from opencell.billing.powerbi_payments import configuration
        with patch.dict("os.environ", {
            "CLIENT_ID": "1a97d0a3-bf0f-45cb-a456-cd55babea57c",
            "POWERBI_WORKSPACE_ID": "1a97d0a3-bf0f-45cb-a456-cd55babea57c",
            "POWERBI_DATASET_ID": "",
        }):
            config = configuration()
        self.assertEqual(config["POWERBI_WORKSPACE_ID"], "b5a8a660-6695-4cb1-a99b-45c829ed8541")

    def test_dataset_id_is_optional_and_discovered(self):
        from unittest.mock import patch, Mock
        from opencell.billing.powerbi_payments import fetch_live
        config = {k: "00000000-0000-0000-0000-000000000000"
                  for k in ("TENANT_ID", "CLIENT_ID", "POWERBI_WORKSPACE_ID")}
        config["CLIENT_SECRET"] = "secret"
        config["POWERBI_DATASET_ID"] = ""
        token = {"access_token": "token"}
        dataset_id = "11111111-1111-1111-1111-111111111111"
        list_response = Mock(ok=True, status_code=200)
        list_response.json.return_value = {"value": [{"id": dataset_id, "name": "Model"}]}
        probe_response = Mock(ok=True, status_code=200)
        probe_response.json.return_value = {"results": [{"tables": [{"rows": [{"[Invoice ID]": "1"}]}]}]}
        query_response = Mock(ok=True, status_code=200)
        query_response.json.return_value = {"results": [{"tables": [{"rows": [
            {"[Customer]": "Client A", "[Count]": 2, "[TotalDays]": 61}]}]}]}
        with patch("opencell.billing.powerbi_payments.msal.ConfidentialClientApplication") as msal_app, \
             patch("opencell.billing.powerbi_payments.requests.get", return_value=list_response), \
             patch("opencell.billing.powerbi_payments.requests.post",
                   side_effect=[probe_response, query_response]) as post:
            msal_app.return_value.acquire_token_for_client.return_value = token
            result = fetch_live(config)
        self.assertEqual(result["status"], "live")
        self.assertEqual(result["dataset_id"], dataset_id)
        self.assertIn(dataset_id, post.call_args_list[1].args[0])

    def test_missing_fact_revenue_reports_clear_error(self):
        from unittest.mock import patch, Mock
        from opencell.billing.powerbi_payments import fetch_live
        config = {k: "00000000-0000-0000-0000-000000000000"
                  for k in ("TENANT_ID", "CLIENT_ID", "POWERBI_WORKSPACE_ID")}
        config["CLIENT_SECRET"] = "secret"
        config["POWERBI_DATASET_ID"] = ""
        token = {"access_token": "token"}
        list_response = Mock(ok=True, status_code=200)
        list_response.json.return_value = {"value": [{"id": "11111111-1111-1111-1111-111111111111"}]}
        probe_response = Mock(ok=True, status_code=200)
        probe_response.json.return_value = {"results": [{"error": {"code": "InvalidColumn"}}]}
        with patch("opencell.billing.powerbi_payments.msal.ConfidentialClientApplication") as msal_app, \
             patch("opencell.billing.powerbi_payments.requests.get", return_value=list_response), \
             patch("opencell.billing.powerbi_payments.requests.post", return_value=probe_response):
            msal_app.return_value.acquire_token_for_client.return_value = token
            with self.assertRaisesRegex(ValueError, "Fact_Revenue"):
                fetch_live(config)

    def test_csv_removes_tabs_and_line_breaks(self):
        import pandas as pd
        csv = safe_csv(pd.DataFrame({"message": ["a\tb\nc\rd"]})).decode("utf-8-sig")
        self.assertNotIn("\t", csv)
        self.assertIn("a b c d", csv)
        self.assertNotIn("a\tb", csv)
        self.assertNotIn("b\nc", csv)
        self.assertNotIn("c\rd", csv)

    def test_grouped_issue_locations_are_displayed(self):
        table = issue_table([dict(code="X", message="Mismatch", sheet="WC",
                                 locations=[dict(row=157, cell=None), dict(row=158, cell=None)])])
        self.assertEqual(table.loc[0, "Source"], "WC!ligne 157, WC!ligne 158")

    def test_alignment_reports_field_values_and_both_rows(self):
        import pandas as pd
        from opencell.billing.mrr_reader import _validate_alignment, _group_issues, DIMENSIONS, BLOCKS
        rows = []
        for n, block in enumerate(BLOCKS.values()):
            row = dict.fromkeys(DIMENSIONS, "same")
            row.update(source_sheet="WC", source_block=block, source_row=47+n*110,
                       project_name="-" if block == "Opening" else "ND")
            rows.append(row)
        errors = _group_issues(_validate_alignment(pd.DataFrame(rows)))
        self.assertEqual(len(errors), 5)
        self.assertIn("ligne 157", errors[0]["message"])
        self.assertIn("ligne 47", errors[0]["message"])
        self.assertIn("project_name", errors[0]["message"])
        self.assertIn("'ND'", errors[0]["message"])
        self.assertIn("'-'", errors[0]["message"])
        self.assertIn("Action", errors[0]["message"])
        self.assertEqual(issue_table(errors).loc[0, "Source"], "WC!ligne 157")


if __name__ == "__main__":
    unittest.main()
