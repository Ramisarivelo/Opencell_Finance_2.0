import unittest
from datetime import date
from pathlib import Path
from unittest.mock import Mock

import pandas as pd

from opencell.cutoff.pca import apply_pca
from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.exporter import PennylaneExporter
from opencell.integrations.pennylane.idempotency import IdempotencyRegistry
from opencell.integrations.pennylane.processor import process_cutoff
from opencell.integrations.pennylane.errors import PennylanePermissionError


class PennylaneExporterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = pd.read_csv(Path(__file__).parent / "cutoff/fixtures/pca_aout_2026.csv", sep=";")
        cls.result = process_cutoff("PCA", source, date(2026, 8, 31))
        accounts = cls.result.journal.get("Numéro de compte", pd.Series(dtype=str)).dropna().astype(str).unique()
        cls.account_ids = {account: f"pl-{account}" for account in accounts}

    def client(self, *, writable=False):
        values = {"PENNYLANE_API_TOKEN": "t", "PENNYLANE_COMPANY_ID": "c"}
        if writable:
            values.update({"PENNYLANE_READ_ONLY": "false", "PENNYLANE_DRY_RUN": "false"})
        client = Mock()
        client.settings = load_settings(environ=values)
        return client

    def kwargs(self):
        return {"journal_id": "journal-test", "account_ids": self.account_ids, "period": "2026-08"}

    def test_simulate_builds_json_without_post(self):
        client = self.client()
        result = PennylaneExporter(client).simulate(self.result, **self.kwargs())
        self.assertEqual(result["mode"], "dry_run")
        self.assertEqual(result["payload"]["journal_id"], "journal-test")
        self.assertTrue(result["payload"]["lines"])
        client.post.assert_not_called()

    def test_publish_requires_explicit_confirmation(self):
        with self.assertRaises(PennylanePermissionError):
            PennylaneExporter(self.client(writable=True)).publish(self.result, approved=False, **self.kwargs())

    def test_publish_calls_post_once_and_blocks_duplicate(self):
        client = self.client(writable=True)
        client.post.return_value = {"id": "entry-1"}
        exporter = PennylaneExporter(client, registry=IdempotencyRegistry())
        first = exporter.publish(self.result, approved=True, **self.kwargs())
        self.assertEqual(first["response"]["id"], "entry-1")
        with self.assertRaises(PennylanePermissionError):
            exporter.publish(self.result, approved=True, **self.kwargs())
        self.assertEqual(client.post.call_count, 1)

    def test_unmapped_account_is_rejected(self):
        with self.assertRaises(ValueError):
            PennylaneExporter(self.client()).simulate(self.result, journal_id="j", account_ids={}, period="2026-08")

    def test_publish_new_accepts_only_new_rows_and_marks_copy_sent(self):
        client = self.client(writable=True)
        client.post.return_value = {"id": "entry-new"}
        source = pd.DataFrame({"Statut synchronisation": ["new"], "pennylane_entry_id": [""]})
        exporter = PennylaneExporter(client, registry=IdempotencyRegistry())
        # The generation result has one source row for every imported row; use
        # the fixture shape so the source-to-journal contract remains explicit.
        source = pd.DataFrame({"Statut synchronisation": ["new"] * len(self.result.frame)})
        first = exporter.publish_new(self.result, source, approved=True, **self.kwargs())
        self.assertEqual(first["mode"], "published")
        self.assertEqual(first["remote_id"], "entry-new")
        self.assertTrue((first["updated_frame"]["Statut synchronisation"] == "sent").all())
        second = exporter.publish_new(self.result, source, approved=True, **self.kwargs())
        self.assertEqual(second["mode"], "duplicate")
        self.assertEqual(client.post.call_count, 1)

    def test_publish_new_rejects_non_new_rows(self):
        source = pd.DataFrame({"Statut synchronisation": ["modified"] * len(self.result.frame)})
        with self.assertRaises(ValueError):
            PennylaneExporter(self.client(writable=True)).publish_new(self.result, source, approved=True, **self.kwargs())


if __name__ == "__main__":
    unittest.main()
