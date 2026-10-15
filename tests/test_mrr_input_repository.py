import tempfile
import unittest
from pathlib import Path

from opencell.billing.mrr_input import OpeningConvention
from opencell.billing.mrr_input.repository import ImmutableVersionError, RepositoryConflict
from opencell.billing.mrr_input.sqlite_repository import SQLiteMRRRepository


def value(month="2026-01", amount="100"):
    return {"scenario": "BC", "client": "Client A", "project_code": "P1",
            "product": "Produit", "frequency": "Monthly", "period": month,
            "mrr": amount, "opening_mrr": "0"}


class SQLiteRepositoryTests(unittest.TestCase):
    def test_persistence_revision_immutability_and_restore(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "mrr.sqlite3"
            repo = SQLiteMRRRepository(path)
            mrr_id = repo.create_mrr("MRR test")
            self.assertEqual(repo.list_mrrs()[0]["id"], mrr_id)
            version = repo.create_version(mrr_id)
            revision = repo.save_rows(version, [value()])
            self.assertEqual(repo.read_rows(version)[0]["mrr"], "100.00")
            repo.set_status(version, "VALIDATED", expected_revision=revision)
            with self.assertRaises(ImmutableVersionError):
                repo.save_rows(version, [value(amount="200")])
            restored = repo.restore_version(version)
            repo.close()
            with SQLiteMRRRepository(path) as reopened:
                self.assertEqual(reopened.read_rows(restored)[0]["mrr"], "100.00")

    def test_revision_conflict_and_backup(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "mrr.sqlite3"
            with SQLiteMRRRepository(path) as repo:
                mrr_id = repo.create_mrr("MRR test")
                version = repo.create_version(mrr_id)
                repo.save_rows(version, [value()])
                with self.assertRaises(RepositoryConflict):
                    repo.save_rows(version, [value(amount="200")], expected_revision=0)
                backup = repo.backup(Path(folder) / "backup.sqlite3")
                self.assertTrue(backup.is_file())

    def test_history_compare_and_restore_backup(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "mrr.sqlite3"
            restored_path = Path(folder) / "restored.sqlite3"
            with SQLiteMRRRepository(path) as repo:
                mrr_id = repo.create_mrr("MRR test")
                first = repo.create_version(mrr_id)
                repo.save_rows(first, [value(amount="100")])
                second = repo.create_version(mrr_id, parent_version_id=first)
                repo.save_rows(second, [value(amount="150")])
                versions = repo.list_versions(mrr_id)
                self.assertEqual(len(versions), 2)
                self.assertEqual(repo.compare_versions(first, second)[0]["status"], "MODIFIED")
                self.assertTrue(repo.list_changes(second))
                backup = repo.backup(Path(folder) / "backup.sqlite3")
            SQLiteMRRRepository.restore_backup(backup, restored_path)
            with SQLiteMRRRepository(restored_path) as restored:
                self.assertEqual(len(restored.list_versions(mrr_id)), 2)

    def test_list_mrrs_returns_local_drafts(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "mrr.sqlite3"
            with SQLiteMRRRepository(path) as repo:
                mrr_id = repo.create_mrr("MRR brouillon")
                self.assertEqual(repo.list_mrrs()[0]["id"], mrr_id)


if __name__ == "__main__":
    unittest.main()
