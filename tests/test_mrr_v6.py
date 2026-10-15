"""Format v6 du MRR : lecture, contrôles bloquants, clôture, ancrage, services, alertes."""
from datetime import date, datetime
from decimal import Decimal
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from opencell.billing import mrr_controls
from opencell.billing.forecast_generator import generate_forecast
from opencell.billing.mrr_reader import closing_month_from_name, load_mrr
from opencell.billing.referential import load_referential
from referential_fixture import referential_bytes
import v6_fixture

NAME = "20260831_Opencell_MRR_v6.xlsx"


class V6Case(unittest.TestCase):
    def setUp(self):
        root = Path(os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir())).resolve()
        self.directory = root / ("v6-" + uuid4().hex)
        self.directory.mkdir()
        self.addCleanup(shutil.rmtree, self.directory)

    def read(self, name=NAME, **kwargs):
        edit = kwargs.pop("sheet_edit", None)
        path = v6_fixture.build(self.directory / name, sheet_edit=edit, **kwargs)
        return load_mrr(path)

    def codes(self, result, kind="errors"):
        return {issue["code"] for issue in result[kind]}


class ReaderTests(V6Case):
    def test_format_scenarios_closing_and_normalized_columns(self):
        r = self.read()
        self.assertEqual(r["errors"], [])
        meta = r["metadata"]
        self.assertEqual(meta["format"], "v6")
        self.assertEqual((meta["closing_month"], meta["closing_source"]), ("2026-08-01", "nom du fichier"))
        data = r["data"]
        self.assertEqual(set(data.scenario), {"BC", "MC", "WC"})
        self.assertEqual(set(data.source_sheet), {"High - Sales ", "Mid - Board ", "Low - Cash"})
        licences = data[(data.scenario == "BC") & (data.revenue_category == "Licensing")]
        self.assertEqual(sorted(licences.line_number.dropna().astype(int).unique()), [1, 2, 3, 4])
        self.assertTrue(licences.deal_status.isna().all())
        # « Saas » / « SaaS Hosting » : un seul libellé, le plus fréquent.
        self.assertEqual(set(licences.loc[licences.line_number == 2, "revenue_subcategory"]), {"Saas Hosting"})
        line2 = licences[licences.line_number == 2].iloc[0]
        self.assertEqual(line2.billing_mode, "Annual")
        self.assertEqual(line2.start_date, datetime(2025, 10, 15))
        services = data[(data.scenario == "BC") & (data.revenue_category == "Professional Services")]
        self.assertEqual(set(services.project_code), {"PSAAA-FR-X"})
        self.assertEqual(set(services.revenue_subcategory), {"Expertise Services"})
        # Colonne d'ouverture : Opening vide lu comme 0, sans erreur.
        opening_dec = licences[(licences.source_block == "Opening") & (licences.period == datetime(2025, 12, 1))]
        self.assertTrue((opening_dec.amount == 0).all())
        self.assertFalse({"ROLLFORWARD", "SUMMARY_CLOSING", "SERVICES_TOTAL", "CUSTOMER_REVENUE"} & self.codes(r, "warnings"))

    def test_block_misalignment_blocks(self):
        def edit(sheet, rows):
            sheet.cell(rows["Churn"][1], 3, "Client B")
        self.assertIn("BLOCK_ALIGNMENT_MISMATCH", self.codes(self.read(sheet_edit=edit)))

    def test_duplicate_key_blocks(self):
        lines = v6_fixture.LINES + [(5, "Client A", "SUAAA-FR-A", "Projet A", "LICENSE ENTERPRISE", "Monthly", None, 1)]
        self.assertIn("DUPLICATE_DIMENSIONS", self.codes(self.read(lines=lines)))

    def test_closing_month_sources(self):
        self.assertEqual(closing_month_from_name("20260831_Opencell_MRR_v6.xlsx"), date(2026, 8, 1))
        self.assertIsNone(closing_month_from_name("Opencell_MRR_v6.xlsx"))
        r = self.read(name="Opencell_MRR_v6.xlsx")
        self.assertIsNone(r["metadata"]["closing_month"])
        self.assertIn("CLOSING_UNKNOWN", self.codes(r, "warnings"))
        forced = load_mrr(self.directory / "Opencell_MRR_v6.xlsx", closing="2026-06")
        self.assertEqual((forced["metadata"]["closing_month"], forced["metadata"]["closing_source"]), ("2026-06-01", "forcé"))

    def test_controls_detect_inconsistencies(self):
        def edit(sheet, rows):
            sheet.cell(rows["Closing MRR"][0], 12, 999)   # Closing de mars incohérent avec Opening + mouvements
        r = self.read(sheet_edit=edit)
        self.assertIn("ROLLFORWARD", self.codes(r, "warnings"))
        self.assertIn("SUMMARY_CLOSING", self.codes(r, "warnings"))
        self.assertIn("CUSTOMER_REVENUE", self.codes(r, "warnings"))


class EngineTests(V6Case):
    def generate(self, referential=None, name=NAME, **kwargs):
        self.reader = self.read(name=name)
        return generate_forecast(self.reader, referential, **kwargs)

    def referential(self, **kwargs):
        return load_referential(referential_bytes(**kwargs), "referentiel.xlsx")

    def test_closing_unknown_blocks_generation_unless_forced(self):
        blocked = self.generate(name="Opencell_MRR_v6.xlsx")
        self.assertIn("CLOSING_UNKNOWN", {e["code"] for e in blocked["errors"]})
        self.assertEqual(blocked["metadata"]["generated_rows"], 0)
        forced = generate_forecast(self.reader, None, closing="2026-08")
        self.assertEqual(forced["errors"], [])
        self.assertTrue(forced["metadata"]["complete"])

    def test_start_date_anchor_services_and_trace(self):
        f = self.generate(self.referential())
        self.assertEqual(f["errors"], [])
        bc = f["forecast_bc"]
        annual = bc[(bc["Long code"] == "SUAAA-FR-A") & (bc["Revenue sub-category"] == "Saas Hosting")]
        self.assertEqual(list(annual["Invoice date"]), [date(2026, 10, 15)])
        self.assertEqual(annual.iloc[0]["Base Amount Ex VAT"], Decimal("600.00"))
        self.assertEqual(annual.iloc[0]["Period end date"], date(2027, 10, 14))
        refs = annual.iloc[0]["source_refs"]
        self.assertEqual(refs[0]["line"], 2)
        self.assertEqual(refs[1]["origin"], "Start date (MRR v6)")
        service = bc[bc["Revenue category"] == "Services"]
        self.assertEqual(list(service["Invoice date"]), [date(2026, 10, 1)])
        row = service.iloc[0]
        self.assertEqual((row["Long code"], row["Short code"], row["Revenue sub-category"], row["Project"]),
                         ("PSAAA-FR-X", "PSAAA", "Expertise Services", "Mission"))

    def test_missing_start_date_uses_first_mrr_month_with_alert(self):
        f = self.generate(self.referential())
        bc = f["forecast_bc"]
        quarterly = bc[bc["Long code"] == "SUAAA-FR-B"]
        self.assertEqual(list(quarterly["Invoice date"]), [date(2026, 9, 1), date(2026, 12, 1)])
        self.assertTrue(all("Start date à compléter dans la v6" in a for a in quarterly["alerts"]))
        self.assertEqual(set(quarterly["status"]), {"INCOMPLETE"})
        self.assertIn("START_DATE_MISSING", {w["code"] for w in f["warnings"]})

    def test_referential_v6_regime_conflict_and_v2_rules_ignored(self):
        billing = [
            {"Client v2": "Client A", "Project Code": "SUAAA-FR-B", "Sous-catégorie v2": "Advanced Support",
             "Billing mode": "Quarterly", "Billing start date": datetime(2025, 11, 1), "Format": "v6"},
            {"Client v2": "Client A", "Project Code": "SUAAA-FR-A", "Sous-catégorie v2": "Saas Hosting",
             "Billing mode": "Annual", "Billing start date": datetime(2025, 1, 1), "Format": "v6"},
            {"Client v2": "Client A", "Project Code": "SUAAA-FR-A", "Sous-catégorie v2": "License Enterprise",
             "Deal status": "Backlog", "Billing mode": "Annual", "Billing start date": datetime(2025, 1, 1)},
        ]
        subcategories = [{"Sous-catégorie v2": "License AI", "Sous-catégorie Forecast": "Advanced Support"}]
        f = self.generate(self.referential(billing=billing, subcategories=subcategories))
        bc = f["forecast_bc"]
        codes = {w["code"] for w in f["warnings"]}
        # Régime v6 appliqué à la ligne sans Start date (ancrage 11/2025 -> nov. 2026).
        self.assertEqual(list(bc[bc["Long code"] == "SUAAA-FR-B"]["Invoice date"]), [date(2026, 11, 1)])
        # Régime v6 visant une ligne avec Start date : signalé, non appliqué.
        self.assertIn("REFERENTIAL_CONFLICT", codes)
        annual = bc[(bc["Long code"] == "SUAAA-FR-A") & (bc["Revenue sub-category"] == "Saas Hosting")]
        self.assertEqual(list(annual["Invoice date"]), [date(2026, 10, 15)])
        # Régime et renommage v2 : jamais appliqués à la v6, mais listés.
        self.assertIn("V2_REGIME_IGNORED", codes)
        self.assertIn("V2_SUBCATEGORY_IGNORED", codes)
        monthly = bc[(bc["Long code"] == "SUAAA-FR-A") & (bc["Revenue sub-category"] == "License Enterprise")]
        self.assertEqual(len(monthly), 4)
        self.assertIn("License AI", set(bc["Revenue sub-category"]))

    def test_deal_status_from_referential_or_summary_alert(self):
        f = self.generate(self.referential())
        self.assertIn("DEAL_STATUS_MISSING", {w["code"] for w in f["warnings"]})
        licences = f["forecast_bc"][f["forecast_bc"]["Revenue category"] != "Services"]
        self.assertTrue(licences["Deal status"].isna().all())
        self.assertEqual(set(licences["status"]) - {"INCOMPLETE"}, {"READY"})  # pas d'effet sur le statut
        deal = [{"Client v2": "Client A", "Project Code": "SUAAA-FR-A", "Deal status": "Backlog"}]
        f = self.generate(self.referential(deal_statuses=deal))
        bc = f["forecast_bc"]
        self.assertEqual(set(bc.loc[bc["Long code"] == "SUAAA-FR-A", "Deal status"]), {"Backlog"})

    def test_residual_mrr_is_generated_with_alert(self):
        f = self.generate(self.referential())
        residue = f["forecast_bc"][f["forecast_bc"]["Long code"] == "SUAAA-FR-C"]
        # Ventilé en Carry-over + Downsell ; chaque facture mensuelle totalise 0,33 €.
        totals = residue.groupby("Period start date")["Base Amount Ex VAT"].sum()
        self.assertEqual(set(totals), {Decimal("0.33")})
        self.assertTrue(all("résidu de MRR" in a for a in residue["alerts"]))

    def test_generated_controls(self):
        f = self.generate(self.referential())
        for code in ("BC", "MC", "WC"):
            self.assertEqual(mrr_controls.generated_services(f, self.reader, code), [])
            coverage = mrr_controls.coverage(f, self.reader, code)
            self.assertEqual(coverage["gaps"], [])
            already = {(a["line"], a["month"]) for a in coverage["already_billed"]}
            self.assertIn((2, date(2026, 9, 1)), already)   # facture annuelle d'octobre 2025
            self.assertFalse({m for line, m in already if line == 3})  # couvert par la facture de septembre


if __name__ == "__main__":
    unittest.main()
