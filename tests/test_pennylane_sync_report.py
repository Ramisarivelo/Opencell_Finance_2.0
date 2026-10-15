import unittest

from opencell.integrations.pennylane.errors import PennylaneAPIError
from opencell.integrations.pennylane.sync_report import SyncReport


class SyncReportTests(unittest.TestCase):
    def setUp(self):
        self.report = SyncReport("259760", "FAE", "2026-08")

    def test_counts_all_required_results(self):
        for mode in ("published", "updated", "unchanged", "duplicate", "conflict", "error"):
            self.report.record({"mode": mode})
        self.assertEqual(self.report.counters(), {
            "Créées": 1, "Mises à jour": 1, "Inchangées": 1,
            "Doublons ignorés": 1, "Conflits": 1, "Erreurs": 1,
        })
        self.assertEqual(self.report.total_operations, 6)

    def test_api_error_has_context_and_action(self):
        error = PennylaneAPIError("debug", status_code=403, endpoint="/ledger_entries")
        detail = self.report.add_error(error, source_id="e1")
        self.assertEqual(detail.module, "FAE")
        self.assertEqual(detail.period, "2026-08")
        self.assertEqual(detail.source_id, "e1")
        self.assertEqual(detail.endpoint, "/ledger_entries")
        self.assertEqual(detail.http_status, 403)
        self.assertEqual(detail.code, "HTTP_403")
        self.assertIn("scope", detail.solution.lower())
        self.assertEqual(self.report.errors, 1)

    def test_serialization_contains_counters_and_finish(self):
        self.report.record({"mode": "created"})
        self.report.finish()
        payload = self.report.to_dict()
        self.assertEqual(payload["counters"]["Créées"], 1)
        self.assertEqual(payload["total_operations"], 1)
        self.assertIsNotNone(payload["finished_at"])

    def test_unknown_result_is_rejected(self):
        with self.assertRaises(ValueError):
            self.report.record({"mode": "not-a-status"})


if __name__ == "__main__":
    unittest.main()
