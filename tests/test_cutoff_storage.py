import unittest
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import pandas as pd

from opencell.cutoff.storage import DraftError, load_draft, save_draft


class CutoffStorageTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path.cwd() / f".cutoff-storage-test-{id(self)}"
        self.directory.mkdir()
        self.frame = pd.DataFrame({
            "Client": ["DEMOCLIENTAD"], "Montant HT": [Decimal("100.00")],
            "TVA": [Decimal("20.00")], "Date début": [datetime(2026, 8, 1)],
            "Date fin": [date(2026, 8, 31)],
            "Commentaire": ["note"],
        })

    def tearDown(self):
        import shutil
        shutil.rmtree(self.directory, ignore_errors=True)

    def test_save_load_round_trip_preserves_decimal_date_and_columns(self):
        path = save_draft("FAE", "2026-08", self.frame, ["Commentaire"], self.directory,
                          custom_column_types={"Commentaire": "texte"})
        loaded = load_draft("FAE", "2026-08", self.directory)
        self.assertEqual(path, self.directory / "FAE" / "2026-08.json")
        pd.testing.assert_frame_equal(loaded["rows"], self.frame)
        self.assertEqual(loaded["custom_columns"], ["Commentaire"])
        self.assertEqual(loaded["rows"].iloc[0]["Montant HT"], Decimal("100.00"))

    def test_months_are_isolated_and_overwrite_requires_confirmation(self):
        save_draft("FAE", "2026-08", self.frame, [], self.directory)
        other = self.frame.copy()
        other.loc[0, "Client"] = "DEMOCLIENTBB"
        save_draft("FAE", "2026-09", other, [], self.directory)
        self.assertEqual(load_draft("FAE", "2026-08", self.directory)["rows"].iloc[0]["Client"], "DEMOCLIENTAD")
        self.assertEqual(load_draft("FAE", "2026-09", self.directory)["rows"].iloc[0]["Client"], "DEMOCLIENTBB")
        with self.assertRaises(DraftError):
            save_draft("FAE", "2026-08", other, [], self.directory)
        save_draft("FAE", "2026-08", other, [], self.directory, overwrite=True)
        self.assertEqual(load_draft("FAE", "2026-08", self.directory)["rows"].iloc[0]["Client"], "DEMOCLIENTBB")

    def test_cutoff_actions_have_independent_drafts(self):
        for action in ("PCA", "CCA", "AAE"):
            frame = self.frame.copy()
            frame["Source"] = "Manuel"
            save_draft(action, "2026-08", frame, ["Commentaire"], self.directory)
            loaded = load_draft(action, "2026-08", self.directory)
            self.assertEqual(loaded["action"], action)
            self.assertEqual(loaded["rows"].iloc[0]["Client"], "DEMOCLIENTAD")
            self.assertTrue((self.directory / action / "2026-08.json").exists())

    def test_corrupt_file_is_an_explicit_error(self):
        path = self.directory / "FAE" / "2026-08.json"
        path.parent.mkdir(parents=True)
        path.write_text("{broken", encoding="utf-8")
        with self.assertRaisesRegex(DraftError, "corrompu"):
            load_draft("FAE", "2026-08", self.directory)

    def test_missing_file_returns_none(self):
        self.assertIsNone(load_draft("FAE", "2026-08", self.directory))


if __name__ == "__main__":
    unittest.main()
