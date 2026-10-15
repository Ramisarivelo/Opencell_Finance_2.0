import unittest

import pandas as pd

from opencell.ui.pennylane_grid import prepare_pennylane_rows, track_changes
from opencell.integrations.pennylane.conflicts import make_conflict, resolve_conflict


class PennylaneConflictTests(unittest.TestCase):
    def setUp(self):
        base = prepare_pennylane_rows(pd.DataFrame({"Libellé": ["Importé"], "Débit": [100], "Source": ["Pennylane : e1"]}))
        self.imported = base.loc[0].to_dict()
        base["pennylane_line_id"] = "l1"
        base.loc[0, "Libellé"] = "Opencell"
        self.frame = track_changes(base)

    def conflict(self):
        return make_conflict(
            self.frame,
            row_index=0,
            imported_values=self.imported,
            remote_values={"Libellé": "Pennylane", "Débit": 120, "Source": "Pennylane : e1"},
            remote_hash="remote-hash",
        )

    def test_conflict_exposes_three_versions(self):
        conflict = self.conflict()
        self.assertEqual(conflict.imported_values["Libellé"], "Importé")
        self.assertEqual(conflict.remote_values["Libellé"], "Pennylane")
        self.assertEqual(conflict.local_values["Libellé"], "Opencell")
        self.assertEqual(conflict.status, "conflict")

    def test_reload_remote_is_explicit_and_local(self):
        result = resolve_conflict(self.frame, self.conflict(), "reload_remote")
        self.assertEqual(result["status"], "unchanged")
        self.assertFalse(result["requires_revalidation"])
        self.assertEqual(result["updated_frame"].loc[0, "Libellé"], "Pennylane")

    def test_keep_local_requires_new_validation(self):
        result = resolve_conflict(self.frame, self.conflict(), "keep_local")
        self.assertEqual(result["status"], "modified")
        self.assertTrue(result["requires_revalidation"])
        self.assertEqual(result["updated_frame"].loc[0, "Libellé"], "Opencell")

    def test_discard_local_restores_imported_version(self):
        result = resolve_conflict(self.frame, self.conflict(), "discard_local")
        self.assertEqual(result["status"], "unchanged")
        self.assertEqual(result["updated_frame"].loc[0, "Libellé"], "Importé")

    def test_unknown_action_is_rejected(self):
        with self.assertRaises(ValueError):
            resolve_conflict(self.frame, self.conflict(), "overwrite")


if __name__ == "__main__":
    unittest.main()
