"""Chargement, validation et recherches du référentiel Forecast."""
from datetime import date
from decimal import Decimal
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from opencell.billing.referential import load_referential, norm
from opencell.billing import resources
from referential_fixture import referential_bytes


class LoadTests(unittest.TestCase):
    def test_types_and_lookups(self):
        ref = load_referential(referential_bytes(
            clients=[{"Client v2": "Société Générale", "End customer": "SG", "Billable customer": "SG SA",
                      "VAT rate": "20 %", "Délai paiement (j)": 45},
                     {"Client v2": "Société Générale", "Long code": "SUSOG-FR-B", "End customer": "SG B",
                      "Billable customer": "SG B SA", "VAT rate": 0, "Délai paiement (j)": 60}],
            billing=[{"Client v2": "Société Générale", "Project Code": "SUSOG-FR-A", "Sous-catégorie v2": "Licence",
                      "Billing mode": "Annual", "Billing start date": date(2025, 12, 15), "MRR concerné": 1000},
                     {"Client v2": "Société Générale", "Project Code": "SUSOG-FR-A", "Sous-catégorie v2": "Licence",
                      "Billing mode": "Monthly", "À partir du": date(2027, 2, 1)},
                     {"Client v2": "Société Générale", "Project Code": "SUSOG-FR-A", "Sous-catégorie v2": "Licence",
                      "Scénario": "WC", "Billing mode": "Quarterly", "Billing start date": date(2026, 1, 1)}],
            subcategories=[{"Sous-catégorie v2": "Licence", "Sous-catégorie Forecast": "License"},
                           {"Sous-catégorie v2": "Maintenance", "Sous-catégorie Forecast": "(vide)"}]), "ref.xlsx")
        self.assertEqual(ref.issues, [])
        self.assertEqual(ref.customer("societe generale")["VAT rate"], Decimal("0.2"))
        self.assertEqual(ref.customer("Société Générale", "SUSOG-FR-B")["Délai paiement (j)"], 60)
        self.assertEqual(ref.customer("Société Générale", "SUSOG-FR-A")["End customer"], "SG")
        regimes = ref.regimes("Société Générale", "SUSOG-FR-A", "licence", "Backlog", "BC")
        self.assertEqual([g.mode for g in regimes], ["Annual", "Monthly"])  # triés par « À partir du »
        self.assertEqual(regimes[0].part, Decimal(1000))
        self.assertEqual(regimes[0].anchor, date(2025, 12, 15))
        self.assertEqual(ref.regimes("Société Générale", "SUSOG-FR-A", "Licence", None, "WC")[0].mode, "Quarterly")
        self.assertIsNone(ref.regimes("Autre", "X", "Licence", None, "BC"))
        self.assertEqual(ref.subcategory("LICENCE"), "License")
        self.assertIsNone(ref.subcategory("Maintenance"))
        self.assertEqual(ref.subcategory("Inconnue"), "Inconnue")
        self.assertEqual(ref.source_name, "ref.xlsx")

    def test_invalid_values_are_reported_not_defaulted(self):
        ref = load_referential(referential_bytes(
            clients=[{"Client v2": "A", "VAT rate": "beaucoup"}, {"Client v2": "B", "Délai paiement (j)": 30.5},
                     {"Client v2": "C", "VAT rate": 0.2}, {"Client v2": "C", "VAT rate": 0}],
            billing=[{"Client v2": "A", "Billing mode": "Weekly"},
                     {"Client v2": "A", "Billing mode": "Annual", "Billing start date": "hier"}],
            extra=[{"Client v2": "A", "Montant mensuel": None}]))
        codes = [(i["code"], i["sheet"]) for i in ref.issues]
        self.assertEqual(codes.count(("REFERENTIAL_VALUE", "Clients")), 2)
        self.assertIn(("REFERENTIAL_DUPLICATE", "Clients"), codes)
        self.assertEqual(codes.count(("REFERENTIAL_VALUE", "Facturation")), 2)
        self.assertIn(("REFERENTIAL_VALUE", "Hors MRR"), codes)
        self.assertEqual(set(k[0] for k in ref.customers), {"c"})
        self.assertEqual(ref.billing, {})

    def test_missing_sheet_or_column_and_unreadable_file(self):
        ref = load_referential(referential_bytes(drop=("Services",)))
        self.assertIn("REFERENTIAL_SHEET_MISSING", {i["code"] for i in ref.issues})
        self.assertEqual(ref.errors, [])
        self.assertEqual(load_referential(b"pas un classeur").issues[0]["code"], "REFERENTIAL_UNREADABLE")

    def test_template_is_empty_and_valid(self):
        template = resources.referential_template()
        self.assertTrue(template.is_file())
        ref = load_referential(template)
        self.assertTrue(ref.empty)
        self.assertEqual(ref.issues, [])

    def test_norm(self):
        self.assertEqual(norm("  L’Oréal – B2B "), "l oreal b2b")


class PathTests(unittest.TestCase):
    def test_environment_then_user_folder(self):
        root = Path(os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir())) / ("ref-" + uuid4().hex)
        root.mkdir()
        self.addCleanup(lambda: [p.unlink() for p in root.iterdir()] and None or root.rmdir())
        explicit = root / "explicite.xlsx"
        explicit.write_bytes(referential_bytes())
        with patch.dict(os.environ, {"OPENCELL_REFERENTIEL": str(explicit)}):
            self.assertEqual(resources.referential_path(), explicit.resolve())
        with patch.dict(os.environ, {"OPENCELL_REFERENTIEL": str(root / "absent.xlsx")}):
            self.assertIsNone(resources.referential_path())
        (root / resources.REFERENTIAL_NAME).write_bytes(referential_bytes())
        with patch.dict(os.environ, {"OPENCELL_USER_DATA_DIR": str(root)}), patch.dict(os.environ, {}, clear=False):
            os.environ.pop("OPENCELL_REFERENTIEL", None)
            self.assertEqual(resources.referential_path(), root.resolve() / resources.REFERENTIAL_NAME)


if __name__ == "__main__":
    unittest.main()
