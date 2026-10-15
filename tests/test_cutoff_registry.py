import unittest

from opencell.cutoff.registry import ACTIONS, action


class CutoffRegistryTests(unittest.TestCase):
    def test_actions_are_ordered_and_pca_is_available(self):
        self.assertEqual([item.code for item in ACTIONS], ["PCA", "FAE", "AAE", "CCA", "FNP"])
        self.assertEqual([item.available for item in ACTIONS], [True, True, True, True, True])
        self.assertEqual([item.domain for item in ACTIONS], ["ventes", "ventes", "ventes", "achats", "achats"])
        self.assertEqual(action("fae").label, "Factures à établir")
        self.assertEqual(action("cca").label, "Charges constatées d'avance")
        self.assertEqual(action("fnp").label, "Factures non parvenues")

    def test_unknown_action_is_explicit(self):
        with self.assertRaisesRegex(ValueError, "inconnue"):
            action("XYZ")


if __name__ == "__main__":
    unittest.main()
