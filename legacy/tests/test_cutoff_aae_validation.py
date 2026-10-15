"""Tests des règles A1-A16 de validation AAE (tâche 4)."""
import unittest
from pathlib import Path

import pandas as pd

from opencell.cutoff.aae import apply_aae
from opencell.cutoff.aae_validation import validate_aae
from opencell.cutoff.referentiel import load_vat_referential

ROOT = Path(__file__).resolve().parents[1]


class AaeValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = load_vat_referential({
            "DEMOCLIENTAZ": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAA": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAC": {"soumis_tva": "non", "taux": "0"},
            "DEMOCLIENTAL": {"soumis_tva": "oui", "taux": "20%"},
            "DEMOCLIENTAF": {"soumis_tva": "oui", "taux": "20%"},
        })
        raw = pd.read_csv(ROOT / "tests/cutoff/fixtures/aae_aout_2026.csv", sep=";", encoding="utf-8-sig")
        cls.frame = apply_aae(raw, cls.ref)

    def test_reference_has_two_non_blocking_warnings(self):
        result = validate_aae(self.frame, "31/08/2026", self.ref)
        self.assertFalse(result.has_blocking)
        self.assertEqual(len(result.errors), 0)
        self.assertEqual(len(result.warnings), 2)
        self.assertEqual(result.statuses.tolist(), ["valide_avertissement", "valide", "valide", "valide", "valide"])
        self.assertEqual({p["code"] for p in result.warnings}, {"A11_PERIOD_MISSING", "A13_REASON_MISSING"})

    def test_blocking_rules(self):
        base = {"Client": "DEMOCLIENTAA", "Libellé facture": "Avoir", "Montant HT": 100,
                "Code analytique": "ANA", "TVA %": "20 %", "N° compte": 706,
                "Date début": "01/08/2026", "Date fin": "31/08/2026", "Raisons": "motif"}
        cases = [
            ({"Client": ""}, "A1_CLIENT_MISSING"),
            ({"Montant HT": "abc"}, "A3_AMOUNT_INVALID"),
            ({"Montant HT": -1}, "A3_AMOUNT_NEGATIVE"),
            ({"N° compte": 601}, "A5_ACCOUNT_INVALID"),
            ({"TVA %": "0 %"}, "A7_VAT_MISMATCH"),
            ({"Date début": "31/08/2026", "Date fin": "01/08/2026"}, "A10_PERIOD_REVERSED"),
        ]
        for changes, code in cases:
            row = {**base, **changes}
            # Les champs calculés sont inutiles pour la validation.
            result = validate_aae(pd.DataFrame([row]), "31/08/2026", self.ref)
            self.assertIn(code, {item["code"] for item in result.errors}, (code, result.problems))
            self.assertEqual(result.statuses.iloc[0], "invalide")

        unknown = {**base, "Client": "NOUVEAU", "TVA %": ""}
        result = validate_aae(pd.DataFrame([unknown]), "31/08/2026", self.ref)
        self.assertIn("A6_VAT_MISSING", {item["code"] for item in result.errors})

        after = {**base, "Date début": "01/09/2026", "Date fin": "30/09/2026"}
        result = validate_aae(pd.DataFrame([after]), "31/08/2026", self.ref)
        self.assertIn("A12_START_AFTER_CUTOFF", {item["code"] for item in result.warnings})
        self.assertFalse(result.has_blocking)

    def test_unknown_client_requires_entered_rate_or_warns(self):
        row = {"Client": "NOUVEAU", "Libellé facture": "Avoir", "Montant HT": 100,
               "Code analytique": "ANA", "N° compte": 706, "Date début": "01/08/2026",
               "Date fin": "31/08/2026", "Raisons": "motif"}
        result = validate_aae(pd.DataFrame([row]), "31/08/2026", self.ref)
        self.assertTrue(result.has_blocking)
        self.assertIn("A6_VAT_MISSING", {item["code"] for item in result.errors})
        row["TVA %"] = "20,00 %"
        result = validate_aae(pd.DataFrame([row]), "31/08/2026", self.ref)
        self.assertFalse(result.has_blocking)
        self.assertIn("A8_CLIENT_UNKNOWN", {item["code"] for item in result.warnings})

    def test_duplicate_is_blocking_only_on_second_row(self):
        row = {"Client": "DEMOCLIENTAA", "Libellé facture": "Avoir", "Montant HT": 100,
               "Code analytique": "ANA", "TVA %": "20 %", "N° compte": 706,
               "Date début": "01/08/2026", "Date fin": "31/08/2026", "Raisons": "motif"}
        result = validate_aae(pd.DataFrame([row, row]), "31/08/2026", self.ref)
        self.assertEqual([p["line"] for p in result.problems if p["code"] == "A14_DUPLICATE"], [2])
        self.assertEqual(result.statuses.tolist(), ["valide", "invalide"])

    def test_suspect_rate_and_import_control_are_warnings(self):
        row = {"Client": "NOUVEAU", "Libellé facture": "Avoir", "Montant HT": 100,
               "Code analytique": "ANA", "TVA %": "40 %", "TVA fichier": 20,
               "N° compte": 706, "Date début": "01/08/2026", "Date fin": "31/08/2026", "Raisons": "motif"}
        result = validate_aae(pd.DataFrame([row]), "31/08/2026", self.ref)
        codes = {item["code"] for item in result.warnings}
        self.assertIn("A8_CLIENT_UNKNOWN", codes)
        self.assertIn("A9_VAT_SUSPECT", codes)
        self.assertIn("A16_CONTROL_MISMATCH", codes)


if __name__ == "__main__":
    unittest.main()
