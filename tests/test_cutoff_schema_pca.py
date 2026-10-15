import unittest

from opencell.cutoff.schema import (
    ACCOUNT_PCA,
    ALLOWED_PCA_REVENUE_ACCOUNTS,
    PCA_ALL_COLUMNS,
    PCA_COLUMNS,
    empty_pca_frame,
    pca_line_label,
    pca_piece_label,
)


class PcaSchemaTests(unittest.TestCase):
    def test_schema_order_and_constants(self):
        self.assertEqual(PCA_COLUMNS, (
            "Client", "N° facture", "Montant HT", "Code analytique", "Date début",
            "Date fin", "Jours", "Prorata", "CA P/L", "PCA bilan", "Compte",
        ))
        self.assertEqual(ACCOUNT_PCA, "4871")
        self.assertEqual(ALLOWED_PCA_REVENUE_ACCOUNTS, ("706", "7069"))

    def test_empty_frame_is_typed_and_ordered(self):
        frame = empty_pca_frame()
        self.assertEqual(list(frame.columns), list(PCA_ALL_COLUMNS))
        self.assertEqual(len(frame), 0)
        self.assertEqual(str(frame["Jours"].dtype), "Int64")
        self.assertEqual(str(frame["Date début"].dtype), "datetime64[ns]")

    def test_labels(self):
        self.assertEqual(pca_piece_label(8), "PCA 8")
        self.assertEqual(pca_line_label("DEMOCLIENTAB", "F-202512-9006"), "DEMOCLI F-202512-9006")
        self.assertEqual(pca_line_label("DEMOCLIENTAB", "F-202512-9006", format_excel=True), "DEMOCLI 2512-9006")


if __name__ == "__main__":
    unittest.main()
