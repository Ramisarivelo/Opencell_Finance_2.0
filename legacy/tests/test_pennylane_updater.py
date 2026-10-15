import unittest
from unittest.mock import Mock

import pandas as pd

from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.updater import PennylaneUpdater
from opencell.ui.pennylane_grid import prepare_pennylane_rows, track_changes


class PennylaneUpdaterTests(unittest.TestCase):
    def client(self):
        client = Mock()
        client.settings = load_settings(environ={
            "PENNYLANE_API_TOKEN": "t", "PENNYLANE_COMPANY_ID": "c",
            "PENNYLANE_READ_ONLY": "false", "PENNYLANE_DRY_RUN": "false",
        })
        return client

    def modified_frame(self):
        frame = prepare_pennylane_rows(pd.DataFrame({"Débit": [100], "Source": ["Pennylane : entry-1"]}))
        frame["pennylane_line_id"] = "line-1"
        frame.loc[0, "Débit"] = 125
        return track_changes(frame), frame["source_row_hash"].iloc[0]

    def test_modified_line_is_re_read_patched_and_marked_sent(self):
        client = self.client()
        frame, original_hash = self.modified_frame()
        client.get.return_value = {"id": "line-1", "source_row_hash": original_hash}
        client.patch.return_value = {"id": "line-1", "updated": True}
        result = PennylaneUpdater(client).update_modified(
            frame, row_index=0, changed_fields={"debit": 125}, approved=True
        )
        self.assertEqual(result["mode"], "updated")
        self.assertEqual(result["updated_frame"].loc[0, "Statut synchronisation"], "sent")
        client.get.assert_called_once_with("/ledger_entries/entry-1/lines/line-1")
        client.patch.assert_called_once_with("/ledger_entries/entry-1/lines/line-1", json={"debit": 125})

    def test_remote_change_is_blocked_and_marked_conflict(self):
        client = self.client()
        frame, _ = self.modified_frame()
        client.get.return_value = {"id": "line-1", "source_row_hash": "different"}
        result = PennylaneUpdater(client).update_modified(
            frame, row_index=0, changed_fields={"debit": 125}, approved=True
        )
        self.assertEqual(result["mode"], "conflict")
        self.assertEqual(result["updated_frame"].loc[0, "Statut synchronisation"], "conflict")
        client.patch.assert_not_called()

    def test_missing_identifier_or_remote_hash_is_blocked(self):
        client = self.client()
        frame, _ = self.modified_frame()
        frame.loc[0, "pennylane_line_id"] = ""
        with self.assertRaises(ValueError):
            PennylaneUpdater(client).update_modified(frame, row_index=0, changed_fields={"debit": 125}, approved=True)
        frame, _ = self.modified_frame()
        client.get.return_value = {"id": "line-1"}
        result = PennylaneUpdater(client).update_modified(frame, row_index=0, changed_fields={"debit": 125}, approved=True)
        self.assertEqual(result["reason"], "REMOTE_HASH_MISSING")


if __name__ == "__main__":
    unittest.main()
