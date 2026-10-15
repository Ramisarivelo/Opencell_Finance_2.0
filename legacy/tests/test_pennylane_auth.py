import unittest

from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.errors import (
    PennylaneConfigurationError,
    PennylanePermissionError,
)


class PennylaneAuthTests(unittest.TestCase):
    def test_safe_defaults_and_headers(self):
        settings = load_settings(environ={
            "PENNYLANE_API_TOKEN": "token-test",
            "PENNYLANE_COMPANY_ID": "company-test",
        })
        self.assertEqual(settings.environment, "sandbox")
        self.assertTrue(settings.read_only)
        self.assertTrue(settings.dry_run)
        self.assertEqual(settings.headers()["Authorization"], "Bearer token-test")

    def test_missing_credentials_is_explicit(self):
        with self.assertRaises(PennylaneConfigurationError):
            load_settings(environ={}).validate()

    def test_writes_are_blocked_in_task_one(self):
        settings = load_settings(environ={
            "PENNYLANE_API_TOKEN": "token-test",
            "PENNYLANE_COMPANY_ID": "company-test",
        })
        with self.assertRaises(PennylanePermissionError):
            settings.validate(for_write=True)

    def test_production_is_rejected_for_writes(self):
        settings = load_settings(environ={
            "PENNYLANE_API_TOKEN": "token-test",
            "PENNYLANE_COMPANY_ID": "company-test",
            "PENNYLANE_ENV": "production",
            "PENNYLANE_READ_ONLY": "false",
            "PENNYLANE_DRY_RUN": "false",
        })
        with self.assertRaises(PennylanePermissionError):
            settings.validate(for_write=True)


if __name__ == "__main__":
    unittest.main()
