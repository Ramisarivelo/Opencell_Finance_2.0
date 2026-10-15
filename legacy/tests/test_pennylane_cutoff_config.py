"""Tests déterministes de la configuration du connecteur Pennylane."""
import unittest

from opencell.integrations.pennylane.cutoff_config import CutoffPennylaneConfig
from opencell.integrations.pennylane.errors import PennylaneConfigurationError, PennylanePermissionError


class PennylaneCutoffConfigTests(unittest.TestCase):
    def test_valid_fae_configuration_is_normalized(self):
        config = CutoffPennylaneConfig(module="fae", company_id=" 259760 ", closing_period="2026-08-31", journal_codes="SIT, SIT", allowed_accounts=["706", "4181"])
        self.assertEqual(config.module, "FAE")
        self.assertEqual(config.company_id, "259760")
        self.assertEqual(config.closing_period_iso, "2026-08-31")
        self.assertEqual(config.journal_codes, ("SIT",))
        self.assertEqual(config.allowed_accounts, ("706", "4181"))
        self.assertTrue(config.read_only)
        self.assertTrue(config.dry_run)

    def test_all_cutoff_modules_are_supported(self):
        for module in ("FAE", "PCA", "CCA", "AAE", "FNP"):
            with self.subTest(module=module):
                CutoffPennylaneConfig(module, "259760", "2026-08-31").validate_for_extraction()

    def test_unknown_module_is_rejected_with_actionable_message(self):
        with self.assertRaisesRegex(PennylaneConfigurationError, "Module de cut-off inconnu"):
            CutoffPennylaneConfig("MRR", "259760", "2026-08-31")

    def test_missing_company_is_rejected(self):
        with self.assertRaisesRegex(PennylaneConfigurationError, "company_id est obligatoire"):
            CutoffPennylaneConfig("FAE", "", "2026-08-31")

    def test_invalid_period_is_rejected(self):
        with self.assertRaisesRegex(PennylaneConfigurationError, "closing_period"):
            CutoffPennylaneConfig("FAE", "259760", "31/08/2026")

    def test_inverted_search_period_is_rejected(self):
        with self.assertRaisesRegex(PennylaneConfigurationError, "search_start"):
            CutoffPennylaneConfig("FAE", "259760", "2026-08-31", search_start="2026-09-01", search_end="2026-08-01")

    def test_invalid_extourne_mode_is_rejected(self):
        with self.assertRaisesRegex(PennylaneConfigurationError, "extourne_mode"):
            CutoffPennylaneConfig("FAE", "259760", "2026-08-31", extourne_mode="manual")

    def test_task_one_refuses_remote_write(self):
        config = CutoffPennylaneConfig("PCA", "259760", "2026-08-31")
        with self.assertRaisesRegex(PennylanePermissionError, "tâche 1"):
            config.validate_for_write()

    def test_unsafe_write_flags_are_rejected(self):
        with self.assertRaisesRegex(PennylanePermissionError, "tâche 1"):
            CutoffPennylaneConfig("CCA", "259760", "2026-08-31", read_only=False, dry_run=False)

    def test_mapping_round_trip(self):
        original = CutoffPennylaneConfig("FNP", "259760", "2026-08-31", journal_codes=("SIT",), allowed_accounts=("401",), document_types=("supplier_invoice",), status=("draft",), extourne_mode="opencell")
        self.assertEqual(CutoffPennylaneConfig.from_mapping(original.to_dict()), original)


if __name__ == "__main__":
    unittest.main()
