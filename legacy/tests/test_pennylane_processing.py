import unittest
from datetime import date
from pathlib import Path

import pandas as pd

from opencell.cutoff.pca import apply_pca
from opencell.integrations.pennylane.idempotency import IdempotencyRegistry, idempotency_key
from opencell.integrations.pennylane.processor import process_cutoff


class PennylaneProcessingTests(unittest.TestCase):
    def test_pca_processing_generates_balanced_result_without_mutating_input(self):
        source = pd.read_csv(Path(__file__).parent / "cutoff/fixtures/pca_aout_2026.csv", sep=";")
        original = source.copy(deep=True)
        result = process_cutoff("PCA", source, date(2026, 8, 31))
        self.assertTrue(source.equals(original))
        self.assertEqual(result.cutoff_type, "PCA")
        self.assertTrue(result.balance["equilibre"])
        self.assertTrue(result.export_allowed)

    def test_unknown_cutoff_is_rejected(self):
        with self.assertRaises(ValueError):
            process_cutoff("UNKNOWN", pd.DataFrame(), date(2026, 8, 31))

    def test_idempotency_key_and_reservation(self):
        journal = pd.DataFrame([{"Date": "2026-08-31", "Débit": 10, "Crédit": 0, "Ligne source": 1}])
        key = idempotency_key("FNP", "2026-08", journal)
        registry = IdempotencyRegistry()
        self.assertTrue(registry.reserve(key))
        self.assertFalse(registry.reserve(key))
        self.assertTrue(registry.contains(key))

    def test_fingerprint_ignores_source_line_and_preserves_content(self):
        first = pd.DataFrame([{"Débit": 10, "Crédit": 0, "Ligne source": 1}])
        second = pd.DataFrame([{"Débit": 10, "Crédit": 0, "Ligne source": 99}])
        self.assertEqual(idempotency_key("CCA", "2026-08", first), idempotency_key("CCA", "2026-08", second))

    def test_remote_key_contains_company_and_both_pennylane_ids(self):
        journal = pd.DataFrame([{"Débit": 10, "Crédit": 0}])
        key = idempotency_key("FAE", "2026-08", journal, company_id="259760",
                              pennylane_entry_id="entry-1", pennylane_line_id="line-1")
        self.assertEqual(key, "OPENCELL|259760|FAE|2026-08|entry-1|line-1")

    def test_same_key_same_hash_is_ignored_and_changed_hash_is_conflict(self):
        registry = IdempotencyRegistry()
        self.assertEqual(registry.record("k", "h1"), "create")
        self.assertEqual(registry.record("k", "h1"), "ignore")
        self.assertEqual(registry.record("k", "h2"), "conflict")

    def test_registry_can_survive_a_new_session(self):
        path = Path(__file__).parent / "_idempotency_test.json"
        try:
            self.assertEqual(IdempotencyRegistry(path=path).record("k", "h1"), "create")
            restored = IdempotencyRegistry(path=path)
            self.assertEqual(restored.decision("k", "h1"), "ignore")
        finally:
            path.unlink(missing_ok=True)

    def test_update_requires_pennylane_entry_and_line_ids(self):
        self.assertTrue(IdempotencyRegistry.update_allowed(pennylane_entry_id="e", pennylane_line_id="l"))
        self.assertFalse(IdempotencyRegistry.update_allowed(pennylane_entry_id="e", pennylane_line_id=None))


if __name__ == "__main__":
    unittest.main()
