import unittest
import pandas as pd

from opencell.ui.pennylane_grid import (
    CURRENT_HASH_COLUMN, SOURCE_HASH_COLUMN, SYNC_STATUS_COLUMN,
    delete_rows, duplicate_rows, mark_deleted_rows, merge_pennylane_rows,
    prepare_pennylane_rows, track_changes,
)


class PennylaneGridTests(unittest.TestCase):
    def test_prepare_adds_traceability_and_keeps_source_copy(self):
        source = pd.DataFrame({"Client": ["A"], "Source": ["Pennylane : e1"], "Montant HT": [10]})
        result = prepare_pennylane_rows(source)
        self.assertEqual(result.loc[0, "pennylane_entry_id"], "e1")
        self.assertEqual(result.loc[0, "Statut synchronisation"], "imported")
        result.loc[0, "Client"] = "B"
        self.assertEqual(source.loc[0, "Client"], "A")

    def test_replace_and_append_are_explicit(self):
        existing = pd.DataFrame({"Client": ["A"]})
        imported = pd.DataFrame({"Client": ["B"], "Source": ["Pennylane : e2"]})
        replaced = merge_pennylane_rows(existing, imported, mode="replace")
        appended = merge_pennylane_rows(existing, imported, mode="append")
        self.assertEqual(replaced["Client"].tolist(), ["B"])
        self.assertEqual(appended["Client"].tolist(), ["A", "B"])
        with self.assertRaises(ValueError):
            merge_pennylane_rows(existing, imported, mode="bad")

    def test_duplicate_marks_copy_as_new_and_clears_remote_id(self):
        frame = prepare_pennylane_rows(pd.DataFrame({"Source": ["Pennylane : e1"]}))
        result = duplicate_rows(frame, [0])
        self.assertEqual(len(result), 2)
        self.assertEqual(result.loc[1, "Statut synchronisation"], "new")
        self.assertEqual(result.loc[1, "pennylane_entry_id"], "")
        self.assertEqual(frame.loc[0, "pennylane_entry_id"], "e1")

    def test_delete_is_local_only(self):
        frame = prepare_pennylane_rows(pd.DataFrame({"Source": ["Pennylane : e1", "Pennylane : e2"]}))
        result = delete_rows(frame, [0])
        self.assertEqual(result["pennylane_entry_id"].tolist(), ["e2"])

    def test_edit_is_detected_and_hashes_are_kept(self):
        frame = prepare_pennylane_rows(pd.DataFrame({"Compte": [706], "Débit": [100.0]}))
        frame.loc[0, "Débit"] = 125.0
        result = track_changes(frame)
        self.assertEqual(result.loc[0, SYNC_STATUS_COLUMN], "modified")
        self.assertNotEqual(result.loc[0, SOURCE_HASH_COLUMN], result.loc[0, CURRENT_HASH_COLUMN])

    def test_unchanged_row_is_explicit(self):
        frame = prepare_pennylane_rows(pd.DataFrame({"Compte": [706], "Crédit": [100.0]}))
        result = track_changes(frame)
        self.assertEqual(result.loc[0, SYNC_STATUS_COLUMN], "unchanged")
        self.assertEqual(result.loc[0, SOURCE_HASH_COLUMN], result.loc[0, CURRENT_HASH_COLUMN])

    def test_new_row_keeps_new_status(self):
        frame = prepare_pennylane_rows(pd.DataFrame({"Compte": [706]}))
        result = duplicate_rows(frame, [0])
        tracked = track_changes(result)
        self.assertEqual(tracked.loc[1, SYNC_STATUS_COLUMN], "new")

    def test_delete_is_marked_for_review_without_erasing_trace(self):
        frame = prepare_pennylane_rows(pd.DataFrame({"Source": ["Pennylane : e1"]}))
        result = mark_deleted_rows(frame, [0])
        self.assertEqual(len(result), 1)
        self.assertEqual(result.loc[0, SYNC_STATUS_COLUMN], "deleted_pending_review")
        self.assertEqual(result.loc[0, "pennylane_entry_id"], "e1")


if __name__ == "__main__":
    unittest.main()
