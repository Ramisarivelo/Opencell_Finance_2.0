"""Non-régression du flux FAE Pennylane (lecture seule)."""
from __future__ import annotations

from datetime import date
from decimal import Decimal
import unittest

from opencell.integrations.pennylane.fae_lines import normalize_ledger_entry_lines
from opencell.integrations.pennylane.fae_reconciliation import reconcile_fae_lines
from opencell.integrations.pennylane.fae_snapshot import LedgerEntryLinesSnapshotExtractor
from opencell.integrations.pennylane.fae_validation import validate_fae_lines


class _PagedClient:
    def __init__(self) -> None:
        self.calls = []

    def get(self, endpoint, *, params):
        self.calls.append((endpoint, dict(params)))
        if len(self.calls) == 1:
            return {"data": [{"id": "l1"}], "next_cursor": "next"}
        return {"data": [{"id": "l2"}]}


class FaePipelineTests(unittest.TestCase):
    def test_snapshot_pagination_is_replayable(self):
        client = _PagedClient()
        snapshot = LedgerEntryLinesSnapshotExtractor(client, page_size=1).extract(
            company_id="company", period_start="2026-08-01", period_end="2026-08-31"
        )
        self.assertEqual(snapshot.page_count, 2)
        self.assertEqual(snapshot.row_count, 2)
        self.assertTrue(snapshot.snapshot_hash)
        self.assertEqual(client.calls[1][1]["cursor"], "next")

    def test_normalization_deduplicates_without_dropping_audit_line(self):
        rows = [
            {"id": "l1", "document_id": "d1", "journal_code": "SIT", "plan_item_number": "706", "debit": "0", "credit": "100"},
            {"id": "l1", "document_id": "d1", "journal_code": "SIT", "plan_item_number": "706", "debit": "0", "credit": "100"},
        ]
        result = normalize_ledger_entry_lines(rows)
        self.assertEqual(len(result.normalized_rows), 1)
        self.assertEqual(len(result.duplicate_rows), 1)

    def test_reconciliation_keeps_unmatched_lines_in_validation(self):
        result = reconcile_fae_lines(
            [{"FAE_Line_ID": "l1", "FAE_Document_ID": "d1", "FAE_Amount_HT": "100"}],
            [],
        )
        self.assertEqual(len(result.unmatched), 1)
        self.assertEqual(result.unmatched[0]["FAE_Reconciliation_Status"], "unmatched_to_validate")

    def test_validation_blocks_quarantine_and_allows_confirmed_line(self):
        valid = validate_fae_lines([{
            "FAE_Line_ID": "l1", "FAE_Reconciliation_Status": "confirmed_not_invoiced",
            "FAE_Amount_HT": Decimal("100"), "FAE_Account": "706", "FAE_Date": date(2026, 8, 31),
        }])
        self.assertTrue(valid.export_allowed)
        invalid = validate_fae_lines([{"FAE_Line_ID": "l2", "FAE_Reconciliation_Status": "to_validate"}])
        self.assertFalse(invalid.export_allowed)
        self.assertEqual(invalid.counts["quarantine"], 1)


if __name__ == "__main__":
    unittest.main()
