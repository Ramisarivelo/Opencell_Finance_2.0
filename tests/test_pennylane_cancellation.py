import unittest
from unittest.mock import Mock

import pandas as pd

from opencell.integrations.pennylane.cancellation import CancellationService
from opencell.integrations.pennylane.cutoff_config import CutoffPennylaneConfig
from opencell.integrations.pennylane.processor import process_cutoff
from opencell.ui.pennylane_grid import track_changes


class CancellationTests(unittest.TestCase):
    def setUp(self):
        self.audit = Mock()
        self.config = CutoffPennylaneConfig('FAE', '259760', '2026-08-31')
        self.service = CancellationService(self.config, self.audit)
        self.frame = pd.DataFrame([{'pennylane_entry_id': 'e1', 'Débit': 120,
                                    'Statut synchronisation': 'imported'}], index=[42])
        self.args = dict(actor='comptable', reason='Correction de pièce')

    def request(self):
        return self.service.request(self.frame, 42, **self.args)

    def test_lifecycle_keeps_row_and_archives_every_transition(self):
        requested = self.request()
        self.assertEqual(requested.at[42, 'Statut synchronisation'], 'deleted')
        self.assertEqual(self.frame.at[42, 'Statut synchronisation'], 'imported')
        approved = self.service.approve(requested, 42, approved=True, **self.args)
        self.assertEqual(approved.at[42, 'cancellation_state'], 'awaiting_accounting_software')
        done = self.service.record_external_result(approved, 42, confirmed=True, reference='OD-123', **self.args)
        self.assertEqual(done.at[42, 'cancellation_state'], 'externally_confirmed')
        self.assertEqual(done.at[42, 'pennylane_entry_id'], 'e1')
        self.assertEqual(done.at[42, 'Débit'], 120)
        self.assertEqual(len(done), 1)
        self.assertEqual(self.audit.append.call_count, 3)
        self.assertEqual(self.audit.append.call_args_list[0].args[0]['before']['Débit'], 120)

    def test_repeat_request_does_not_duplicate_audit(self):
        requested = self.request()
        repeated = self.service.request(requested, 42, **self.args)
        pd.testing.assert_frame_equal(requested, repeated)
        self.audit.append.assert_called_once()

    def test_approval_and_result_require_explicit_confirmation(self):
        requested = self.request()
        with self.assertRaises(PermissionError):
            self.service.approve(requested, 42, approved=False, **self.args)
        with self.assertRaises(ValueError):
            self.service.record_external_result(requested, 42, confirmed=True, reference='OD', **self.args)
        approved = self.service.approve(requested, 42, approved=True, **self.args)
        with self.assertRaises(PermissionError):
            self.service.record_external_result(approved, 42, confirmed=True, reference='', **self.args)

    def test_null_identifiers_and_other_policy_are_rejected(self):
        for value in (None, pd.NA, float('nan'), ''):
            with self.subTest(value=value):
                frame = self.frame.copy()
                frame['pennylane_entry_id'] = value
                with self.assertRaises(ValueError):
                    self.service.request(frame, 42, **self.args)
        config = CutoffPennylaneConfig('FAE', 'c', '2026-08-31', extourne_mode='opencell')
        with self.assertRaises(PermissionError):
            CancellationService(config, self.audit).request(self.frame, 42, **self.args)
        self.audit.append.assert_not_called()

    def test_audit_failure_does_not_modify_source(self):
        original = self.frame.copy(deep=True)
        self.audit.append.side_effect = OSError('disque indisponible')
        with self.assertRaises(OSError):
            self.request()
        pd.testing.assert_frame_equal(original, self.frame)

    def test_deleted_status_survives_tracking_and_blocks_generation(self):
        requested = self.request()
        self.assertEqual(track_changes(requested).iloc[0]['Statut synchronisation'], 'deleted')
        with self.assertRaisesRegex(ValueError, 'audit'):
            process_cutoff('FAE', requested, self.config.closing_period)

    def test_each_module_uses_accounting_software_policy(self):
        for module in ('FAE', 'PCA', 'CCA', 'AAE', 'FNP'):
            with self.subTest(module=module):
                service = CancellationService(CutoffPennylaneConfig(module, 'c', '2026-08-31'), self.audit)
                result = service.request(self.frame, 42, **self.args)
                self.assertEqual(result.at[42, 'cancellation_action'], 'review_in_accounting_software')


if __name__ == '__main__':
    unittest.main()
