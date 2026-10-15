"""Tests d'import et de détection AAE (tâche 6)."""
import io
import unittest
from decimal import Decimal
from pathlib import Path

import pandas as pd
from openpyxl import Workbook

from opencell.cutoff.aae_import import AAE_SPEC, AaeImportError, reconcile, to_aae_frame
from opencell.cutoff.detection import detect
from opencell.cutoff.referentiel import load_vat_referential

ROOT = Path(__file__).resolve().parents[1]


def workbook_bytes(rows, *, sheet="AAE"):
    book = Workbook()
    ws = book.active
    ws.title = sheet
    ws.append(["OPENCELL", None])
    ws.append(["AAE", None])
    ws.append([None, None])
    ws.append([None, None])
    ws.append([None, "Client", "Libellé facture", "Montant HT", "Code analytique", "TVA %", "TVA", "TTC", "N° compte", "Date début", "Date fin", "Raisons", "Actions"])
    for row in rows:
        ws.append([None, *row])
    ws.append([" TOTAL AVOIRS A ETABLIR", None, None, sum(float(row[2]) for row in rows), None, None, sum(float(row[5]) for row in rows), sum(float(row[6]) for row in rows)])
    stream = io.BytesIO()
    book.save(stream)
    return stream.getvalue()


class AaeImportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = load_vat_referential({"DEMOCLIENTAZ": {"soumis_tva": "oui", "taux": "20%"}})
        cls.rows = [["DEMOCLIENTAZ", "Avoir janvier", 5000, "SUTST-FR-T20", "20 %", 1000, 6000, 706, None, None, "", ""]]

    def test_reference_workbook_is_detected_and_reconciled(self):
        path = Path("C:/Users/User1/Downloads/20260831_Opencell_Cut-off.xlsx")
        if not path.exists():
            self.skipTest("Classeur de référence non disponible sur cet environnement")
        result = detect(path.read_bytes(), path.name, AAE_SPEC)
        self.assertEqual(result.status, "pret")
        self.assertEqual(result.type_detecte, "aae")
        self.assertEqual(result.header_row, 5)
        self.assertEqual(result.sheet_name, "AAE")
        self.assertEqual(len(result.rows), 1)
        self.assertEqual(result.total_row, 12)
        frame = to_aae_frame(result)
        self.assertEqual(frame.iloc[0]["Ligne fichier"], 6)
        self.assertIsNone(frame.iloc[0]["TVA"])
        report = reconcile(frame, result, self.ref)
        self.assertTrue(report["coherent"])
        self.assertEqual(report["alerts"], [])

    def test_reserved_empty_rows_and_total_are_handled(self):
        rows = [self.rows[0], ["DEMOCLIENTAZ", "Avoir février", 100, "ANA", "20 %", 20, 120, 706, None, None, "", ""]]
        content = workbook_bytes(rows)
        result = detect(content, "aae.xlsx", AAE_SPEC)
        self.assertEqual(result.type_detecte, "aae")
        self.assertEqual(len(result.rows), 2)
        self.assertIsNotNone(result.total_row)
        frame = to_aae_frame(result)
        self.assertEqual(list(frame["Ligne fichier"]), [6, 7])

    def test_csv_and_renamed_columns_are_converted(self):
        csv = "Client;Désignation;HT;Analytique;Taux TVA;Compte général;Motif\nSiplec;Avoir;1 234,56;ANA;20,00 %;706;remise\n".encode("utf-8-sig")
        result = detect(csv, "aae.csv", AAE_SPEC)
        self.assertEqual(result.status, "pret")
        frame = to_aae_frame(result)
        self.assertEqual(frame.iloc[0]["Montant HT"], Decimal("1234.56"))
        self.assertEqual(frame.iloc[0]["TVA %"], Decimal("0.20"))
        self.assertEqual(frame.iloc[0]["N° compte"], "706")

    def test_controls_are_not_reused_and_default_account_is_reported(self):
        result = detect(workbook_bytes(self.rows), "aae.xlsx", AAE_SPEC)
        options = {"warnings": []}
        frame = to_aae_frame(result, options=options)
        self.assertIsNone(frame.iloc[0]["TVA"])
        self.assertIsNone(frame.iloc[0]["TTC"])
        self.assertNotIn("TVA fichier", frame.columns)
        self.assertEqual(options["warnings"], [])

    def test_reconcile_reports_line_control_difference(self):
        result = detect(workbook_bytes(self.rows), "aae.xlsx", AAE_SPEC)
        frame = to_aae_frame(result)
        frame.attrs["aae_import_controls"][0]["TVA"] = 999
        report = reconcile(frame, result, self.ref)
        self.assertFalse(report["coherent"])
        self.assertTrue(any("TVA du fichier" in alert for alert in report["alerts"]))

    def test_fae_sheet_is_refused(self):
        content = workbook_bytes([["DEMOCLIENTAZ", "Avoir", 100, "ANA", "20 %", 20, 120, 706, None, None, "", ""]], sheet="FAE ")
        # La signature FAE est explicite dans une colonne dédiée.
        book = Workbook()
        ws = book.active
        ws.title = "FAE "
        ws.append(["FAE"])
        ws.append(["Client", "Libellé facture", "Montant HT", "Code analytique", "Date facturation anticipée", "N° compte"])
        ws.append(["DEMOCLIENTAZ", "Avoir", 100, "ANA", "01/09/2026", 706])
        stream = io.BytesIO(); book.save(stream)
        result = detect(stream.getvalue(), "fae.xlsx", AAE_SPEC)
        self.assertEqual(result.type_detecte, "fae")
        with self.assertRaises(AaeImportError):
            to_aae_frame(result)

    def test_missing_label_is_mapping_incomplete(self):
        csv = "Client;Montant HT;Code analytique;TVA %\nSiplec;100;ANA;20 %\n".encode("utf-8-sig")
        result = detect(csv, "incomplet.csv", AAE_SPEC)
        self.assertEqual(result.status, "mapping_incomplet")
        with self.assertRaises(AaeImportError):
            to_aae_frame(result)


if __name__ == "__main__":
    unittest.main()
