import unittest
from datetime import date
from pathlib import Path
import shutil
from uuid import uuid4

import pandas as pd

from opencell.integrations.pennylane.production import ProductionChecklist, assert_production_ready
from opencell.integrations.pennylane.reconciliation import PublicationAudit, reconcile_publication
from opencell.integrations.pennylane.processor import process_cutoff
from opencell.integrations.pennylane.errors import PennylanePermissionError


class PennylaneReconciliationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = pd.read_csv(Path(__file__).parent / "cutoff/fixtures/pca_aout_2026.csv", sep=";")
        cls.result = process_cutoff("PCA", source, date(2026, 8, 31))

    def test_reconciliation_accepts_matching_line_count(self):
        report = reconcile_publication(self.result, {"id": "entry-1", "line_count": len(self.result.journal)}, period="2026-08")
        self.assertEqual(report.status, "ok")
        self.assertEqual(report.remote_id, "entry-1")

    def test_reconciliation_rejects_mismatch(self):
        report = reconcile_publication(self.result, {"line_count": 1}, period="2026-08")
        self.assertEqual(report.status, "mismatch")

    def test_audit_is_append_only_jsonl(self):
        directory = Path("tmp-test") / f"pennylane-audit-{uuid4().hex}"
        directory.mkdir(parents=True)
        try:
            path = directory / "audit.jsonl"
            audit = PublicationAudit(path)
            audit.append_report(reconcile_publication(self.result, {"id": "x"}, period="2026-08"))
            self.assertEqual(len(path.read_text(encoding="utf-8").splitlines()), 1)
            self.assertIn("reconciliation", path.read_text(encoding="utf-8"))
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    def test_production_gate_requires_all_proofs(self):
        with self.assertRaises(PennylanePermissionError):
            assert_production_ready(ProductionChecklist(), {"PENNYLANE_ENV": "production", "PENNYLANE_PRODUCTION_APPROVED": "true"})
        checklist = ProductionChecklist(True, True, True, True, True, True)
        with self.assertRaises(PennylanePermissionError):
            assert_production_ready(checklist, {"PENNYLANE_ENV": "production"})
        assert_production_ready(checklist, {"PENNYLANE_ENV": "production", "PENNYLANE_PRODUCTION_APPROVED": "true"})


if __name__ == "__main__":
    unittest.main()
