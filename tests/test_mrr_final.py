"""MRR final du directeur : N scénarios, Summary, clôture, n° de ligne répétés et contrôles de saisie.

Le classeur de test reprend la structure du MRR final (feuilles « Board - Forecast » et « Sales - Funnel »,
Summary à blocs de scénario) sans ses données. Le fichier réel est contrôlé dans test_mrr_final_validation.py.
"""
from datetime import date, datetime
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from uuid import uuid4

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from opencell.billing import mrr_controls, scenarios
from opencell.billing.forecast_generator import generate_forecast
from opencell.billing.mrr_reader import closing_month_from_summary, load_mrr
from opencell.billing.workflow import create_scenario_download
from opencell.export.excel import export_forecast, preview_frames, recap_frames
import v6_fixture

NAME = "20260930_Opencell_MRR_v1.xlsx"   # comme le MRR final : la date du nom n'est pas le mois de clôture
M = lambda year, month: datetime(year, month, 1)
# Un MRR qui varie chaque mois : le Summary désigne un seul mois de clôture (août 2026).
RAMP = {m: 100 + 10 * i for i, m in enumerate(v6_fixture.MONTHS)}
LINES = [
    (1, "Client A", "SUAAA-FR-A", "Projet A", "License Enterprise", "Monthly", None, RAMP),
    (2, "Client A", "SUAAA-FR-A", "Projet A", "Saas Hosting", "Annual", datetime(2025, 10, 15), 50),
    (3, "Client A", "SUAAA-FR-B", "-", "Advanced Support", "Quarterly", None, 30),
]


class FinalCase(unittest.TestCase):
    def setUp(self):
        root = Path(os.environ.get("MRR_TEST_TMPDIR", tempfile.gettempdir())).resolve()
        self.directory = root / ("final-" + uuid4().hex)
        self.directory.mkdir()
        self.addCleanup(shutil.rmtree, self.directory)

    def build(self, name=NAME, *, lines=None, names=v6_fixture.FINAL_SHEET_NAMES, summary=True, **options):
        lines = LINES if lines is None else lines
        path = v6_fixture.build(self.directory / name, lines=lines, sheet_names=names)
        if summary:
            v6_fixture.write_summary(path, lines=lines, **options)
        return path

    def read(self, name=NAME, **kwargs):
        load = {key: kwargs.pop(key) for key in ("closing", "scenario_sheets") if key in kwargs}
        return load_mrr(self.build(name, **kwargs), **load)

    def codes(self, result, kind="errors"):
        return {issue["code"] for issue in result[kind]}


class ScenarioTests(FinalCase):
    def test_two_scenarios_only(self):
        r = self.read()
        self.assertEqual(r["errors"], [])
        meta = r["metadata"]
        self.assertEqual((meta["format"], meta["scenarios"]), ("v6", ["BC", "MC"]))
        self.assertEqual(meta["scenario_labels"], {"BC": "Board - Forecast", "MC": "Sales - Funnel"})
        self.assertEqual(set(r["data"].scenario), {"BC", "MC"})
        self.assertNotIn("MISSING_SCENARIO", self.codes(r, "warnings"))

    def test_format_is_detected_by_structure_not_by_sheet_names(self):
        # Les feuilles ont un nom d'une autre version : la structure seule décide du format.
        r = self.read(names=("Sales - Funnel", "Board - Forecast"))
        self.assertEqual(r["errors"], [])
        self.assertEqual(r["metadata"]["format"], "v6")
        self.assertEqual(set(r["data"].loc[r["data"].source_sheet == "Board - Forecast", "scenario"]), {"BC"})

    def test_names_are_matched_without_case_spaces_or_dashes(self):
        r = self.read(names=("  board   -  FORECAST ", "sales_funnel"))
        self.assertEqual(r["errors"], [])
        self.assertEqual(r["metadata"]["scenarios"], ["BC", "MC"])

    def test_unknown_scenario_sheet_blocks(self):
        r = self.read(names=("Board - Forecast ", "Cash - Downside"))
        self.assertIn("UNKNOWN_SCENARIO_SHEET", self.codes(r))
        self.assertIn("Cash - Downside", next(e["message"] for e in r["errors"] if e["code"] == "UNKNOWN_SCENARIO_SHEET"))
        self.assertFalse(r["metadata"]["valid"])
        self.assertEqual(generate_forecast(r, None)["metadata"]["generated_rows"], 0)

    def test_configurable_table_adds_a_third_scenario(self):
        table = tuple(scenarios.SCENARIO_ALIASES) + (("Cash - Downside", "WC"),)
        r = self.read(names=("Board - Forecast ", "Sales - Funnel", "Cash - Downside"), scenario_sheets=table)
        self.assertEqual(r["errors"], [])
        self.assertEqual(r["metadata"]["scenarios"], ["BC", "MC", "WC"])

    def test_two_sheets_for_one_scenario_block(self):
        r = self.read(names=("Board - Forecast ", "Board case"))
        self.assertIn("DUPLICATE_SCENARIO", self.codes(r))

    def test_ambiguous_table_is_refused(self):
        r = self.read(scenario_sheets=(("Board - Forecast", "BC"), ("board forecast", "MC")))
        self.assertIn("SCENARIO_TABLE", self.codes(r))

    def test_other_sheets_are_reported_not_imported(self):
        path = self.build()
        book = openpyxl.load_workbook(path)
        book.create_sheet("Brouillon")
        book.save(path)
        r = load_mrr(path, source_name=NAME)
        self.assertEqual(r["errors"], [])
        self.assertIn("IGNORED_SHEET", self.codes(r, "warnings"))

    def test_summary_is_read_as_recap(self):
        r = self.read()
        recap = r["recap"]
        self.assertTrue(recap["available"])
        self.assertEqual(recap["sheet"], "Summary")
        self.assertEqual(list(recap["scenarios"]), ["BC", "MC"])
        bc = recap["scenarios"]["BC"]
        self.assertEqual(bc["name"], "BOARD CASE: Forecast")
        self.assertEqual(bc["periods"]["ytd"]["fiscal_year"], 2026)
        self.assertAlmostEqual(bc["metrics"]["Net MRR"]["ytd"], 0.26)
        frames = recap_frames(r)
        self.assertEqual(list(frames), ["BC", "MC"])
        self.assertEqual(frames["BC"].iloc[0, 0], "Net MRR")


class ClosingTests(FinalCase):
    def test_closing_comes_from_the_summary_and_beats_the_file_name(self):
        r = self.read()
        meta = r["metadata"]
        self.assertEqual((meta["closing_month"], meta["closing_source"]), ("2026-08-01", "Summary"))
        self.assertIn("CLOSING_SOURCE_CONFLICT", self.codes(r, "warnings"))   # nom du fichier : 30/09
        self.assertNotIn("CLOSING_AMBIGUOUS", self.codes(r, "warnings"))

    def test_no_conflict_when_the_file_name_agrees(self):
        r = self.read(name="20260831_Opencell_MRR_v1.xlsx")
        self.assertEqual(r["metadata"]["closing_month"], "2026-08-01")
        self.assertNotIn("CLOSING_SOURCE_CONFLICT", self.codes(r, "warnings"))

    def test_indistinguishable_months_keep_the_last_with_an_alert(self):
        steady = {m: (100 if m <= M(2026, 8) else 120) for m in v6_fixture.MONTHS}
        flat = [(1, "Client A", "SUAAA-FR-A", "Projet A", "License Enterprise", "Monthly", None, steady)]
        r = self.read(lines=flat)   # MRR constant de janvier à août : ces mois donnent le même Summary
        self.assertEqual(r["metadata"]["closing_month"], "2026-08-01")
        self.assertIn("CLOSING_AMBIGUOUS", self.codes(r, "warnings"))
        named = self.read(name="20260531_Opencell_MRR_v1.xlsx", lines=flat)
        self.assertEqual((named["metadata"]["closing_month"], named["metadata"]["closing_source"]),
                         ("2026-05-01", "Summary"))   # le nom du fichier départage les candidats

    def test_summary_that_matches_nothing_falls_back_to_the_file_name(self):
        r = self.read(ytd_shift=12345)
        meta = r["metadata"]
        self.assertEqual((meta["closing_month"], meta["closing_source"]), ("2026-09-01", "nom du fichier"))
        self.assertTrue({"SUMMARY_CLOSING_INCONCLUSIVE", "CLOSING_FROM_FILENAME"} <= self.codes(r, "warnings"))

    def test_nothing_conclusive_blocks_generation_unless_forced(self):
        r = self.read(name="Opencell_MRR.xlsx", ytd_shift=12345)
        self.assertIsNone(r["metadata"]["closing_month"])
        self.assertIn("CLOSING_UNKNOWN", self.codes(r, "warnings"))
        blocked = generate_forecast(r, None)
        self.assertIn("CLOSING_UNKNOWN", {e["code"] for e in blocked["errors"]})
        self.assertEqual(blocked["metadata"]["generated_rows"], 0)
        forced = load_mrr(self.directory / "Opencell_MRR.xlsx", closing="2026-07")
        self.assertEqual((forced["metadata"]["closing_month"], forced["metadata"]["closing_source"]), ("2026-07-01", "forcé"))

    def test_helper_needs_every_scenario_to_agree(self):
        recap = {"scenarios": {code: {"periods": {"ytd": {"fiscal_year": 2026}}, "metrics": {"Net MRR": {"ytd": 1.0}}}
                               for code in ("BC", "MC")}}
        totals = {"BC": {date(2026, 3, 1): 1000.4, date(2026, 4, 1): 1500}, "MC": {date(2026, 4, 1): 1000.0}}
        self.assertEqual(closing_month_from_summary(recap, totals)[0], [])   # mars seulement en BC, avril en MC : rien de commun
        totals["MC"][date(2026, 3, 1)] = 999.6
        self.assertEqual(closing_month_from_summary(recap, totals)[0], [date(2026, 3, 1)])
        totals["BC"][date(2025, 3, 1)] = 1000   # un autre exercice n'est jamais candidat
        self.assertEqual(closing_month_from_summary(recap, totals)[0], [date(2026, 3, 1)])


class DuplicateLineNumberTests(FinalCase):
    # Comme DEMOCLIENTAT dans le MRR final : deux lignes portent le n° 54.
    DOUBLE = LINES + [
        (3, "Client B", "SUBBB-FR-A", "Projet B", "Solution Support", "Semi-annual", None, 3400),
    ]

    def test_repeated_number_warns_but_keeps_both_lines(self):
        r = self.read(lines=self.DOUBLE)
        self.assertEqual(r["errors"], [])
        self.assertIn("DUPLICATE_LINE_NUMBER", self.codes(r, "warnings"))
        licences = r["data"][(r["data"].scenario == "BC") & (r["data"].revenue_category == "Licensing")]
        self.assertEqual(licences.source_row.nunique(), 6 * 4)   # quatre lignes x six blocs
        self.assertEqual(sorted(licences.row_key.astype(str).unique()), ["1", "2", "3", "3#2"])
        self.assertEqual(sorted(licences.line_number.dropna().astype(int).unique()), [1, 2, 3])

    def test_both_lines_are_billed_and_reconcile(self):
        r = self.read(lines=self.DOUBLE)
        f = generate_forecast(r, None)
        self.assertEqual(f["errors"], [])
        bc = f["forecast_bc"]
        self.assertEqual(set(bc.loc[bc["Long code"] == "SUBBB-FR-A", "Revenue sub-category"]), {"Solution Support"})
        self.assertFalse(bc[bc["Long code"] == "SUAAA-FR-B"].empty)
        keys = {ref["line"] for refs in bc["source_refs"] for ref in refs if ref.get("role") == "Closing"}
        self.assertEqual(keys, {1, 2, 3, "3#2"})
        for code in ("BC", "MC"):
            self.assertEqual(mrr_controls.coverage(f, r, code)["gaps"], [])

    def test_misaligned_repeated_number_still_blocks(self):
        def edit(sheet, rows):
            sheet.cell(rows["Churn"][3], 3, "Client C")   # la 2e ligne n°3 du bloc Churn change de client
        path = v6_fixture.build(self.directory / NAME, lines=self.DOUBLE, sheet_names=v6_fixture.FINAL_SHEET_NAMES,
                                sheet_edit=edit)
        self.assertIn("BLOCK_ALIGNMENT_MISMATCH", {e["code"] for e in load_mrr(path)["errors"]})


class DataControlTests(FinalCase):
    def test_non_monthly_line_without_start_date(self):
        r = self.read()
        messages = [w["message"] for w in r["warnings"] if w["code"] == "MISSING_START_DATE"]
        self.assertEqual(len(messages), 1)
        self.assertIn("n°3 Client A / SUAAA-FR-B / Advanced Support (Quarterly)", messages[0])
        self.assertIn("scénarios : BC, MC", messages[0])   # le constat n'est listé qu'une fois

    def test_probable_duplicate_same_movement_amount_and_month(self):
        rise = {m: (100 if m < M(2026, 4) else 108) for m in v6_fixture.MONTHS}
        lines = [(1, "Client A", "SUAAA-FR-X", "P", "License Enterprise", "Monthly", None, rise),
                 (2, "Client A", "SUAAA-FR-X", "P", "Advanced Support", "Monthly", None, dict(rise)),
                 (3, "Client A", "SUAAA-FR-Y", "P", "License AI", "Monthly", None, dict(rise))]   # autre code : pas un doublon
        r = self.read(lines=lines)
        duplicates = [w for w in r["warnings"] if w["code"] == "PROBABLE_DUPLICATE"]
        self.assertEqual(len(duplicates), 1)
        text = duplicates[0]["message"]
        self.assertIn("n°1 (License Enterprise)", text)
        self.assertIn("n°2 (Advanced Support)", text)
        self.assertNotIn("n°3", text)
        self.assertIn("04/2026", text)

    def test_different_amounts_are_not_duplicates(self):
        first = {m: (100 if m < M(2026, 4) else 108) for m in v6_fixture.MONTHS}
        second = {m: (100 if m < M(2026, 4) else 109) for m in v6_fixture.MONTHS}
        lines = [(1, "Client A", "SUAAA-FR-X", "P", "License Enterprise", "Monthly", None, first),
                 (2, "Client A", "SUAAA-FR-X", "P", "Advanced Support", "Monthly", None, second)]
        self.assertNotIn("PROBABLE_DUPLICATE", self.codes(self.read(lines=lines), "warnings"))

    def test_temporary_transfer_mirrored_on_another_line(self):
        bump = {m: (1000 + (500 if M(2026, 10) <= m < M(2026, 12) else 0)) for m in v6_fixture.MONTHS}
        other = dict(bump)
        lines = [(1, "Eircom", "SUTST-FR-T12", "P", "License Enterprise", "Monthly", None, bump),
                 (2, "Eircom", "SUTST-FR-T13", "P", "License Enterprise", "Monthly", None, other),
                 (3, "Autre", "SUOTH-FR-A", "P", "License Enterprise", "Monthly", None, dict(bump))]
        r = self.read(lines=lines)
        transfers = [w for w in r["warnings"] if w["code"] == "TEMPORARY_TRANSFER"]
        self.assertEqual(len(transfers), 1)
        self.assertIn("Eircom : mouvement +500 € en 10/2026 puis -500 € en 12/2026", transfers[0]["message"])
        self.assertIn("à l'identique", transfers[0]["message"])
        # Les mêmes mouvements sur une ligne seule ne sont pas un transfert.
        single = self.read(lines=[lines[0]])
        self.assertNotIn("TEMPORARY_TRANSFER", self.codes(single, "warnings"))

    def test_mirrored_transfer_with_opposite_signs(self):
        up = {m: (1000 + (500 if M(2026, 10) <= m < M(2026, 12) else 0)) for m in v6_fixture.MONTHS}
        down = {m: (1000 - (500 if M(2026, 10) <= m < M(2026, 12) else 0)) for m in v6_fixture.MONTHS}
        lines = [(1, "Eircom", "SUTST-FR-T12", "P", "License Enterprise", "Monthly", None, up),
                 (2, "Eircom", "SUTST-FR-T13", "P", "License Enterprise", "Monthly", None, down)]
        r = self.read(lines=lines)
        message = next(w["message"] for w in r["warnings"] if w["code"] == "TEMPORARY_TRANSFER")
        self.assertIn("en miroir", message)


class ScenarioCountTests(FinalCase):
    def generate(self, **kwargs):
        self.reader = self.read(**kwargs)
        return generate_forecast(self.reader, None)

    def test_only_present_scenarios_are_generated(self):
        f = self.generate()
        self.assertEqual(f["errors"], [])
        self.assertEqual(f["metadata"]["scenario_codes"], ["BC", "MC"])
        self.assertTrue({"forecast_bc", "forecast_mc"} <= set(f))
        self.assertNotIn("forecast_wc", f)
        self.assertEqual(set(f["metadata"]["scenarios"]), {"BC", "MC"})
        self.assertTrue(f["metadata"]["complete"])
        self.assertEqual(f["metadata"]["generated_rows"], len(f["forecast_bc"]) + len(f["forecast_mc"]))
        self.assertEqual(scenarios.present(f), ["BC", "MC"])

    def test_identical_scenarios_give_identical_forecasts(self):
        f = self.generate()
        columns = [c for c in f["forecast_bc"].columns if c not in ("scenario", "decision_id", "source_refs")]
        self.assertEqual(f["forecast_bc"][columns].to_dict("records"), f["forecast_mc"][columns].to_dict("records"))

    def test_scenarios_that_differ_are_computed_separately(self):
        path = self.build(lines=LINES)
        book = openpyxl.load_workbook(path)
        sales = book["Sales - Funnel"]
        closing_rows = [r for r in range(1, sales.max_row + 1) if sales.cell(r, 2).value == "Closing MRR"]
        first = closing_rows[-1] + 1
        for column in range(9 + 10, 9 + 13):   # octobre à décembre 2026 : MRR de la ligne 1 plus bas en MC
            sales.cell(first, column, 50)
        book.save(path)
        reader = load_mrr(path, source_name=NAME)
        f = generate_forecast(reader, None, closing="2026-08")
        totals = {code: f["metadata"]["scenarios"][code]["total_ex_vat"] for code in ("BC", "MC")}
        self.assertLess(totals["MC"], totals["BC"])

    def test_three_scenarios_are_still_supported(self):
        table = tuple(scenarios.SCENARIO_ALIASES) + (("Cash - Downside", "WC"),)
        self.reader = self.read(names=("Board - Forecast ", "Sales - Funnel", "Cash - Downside"), scenario_sheets=table)
        f = generate_forecast(self.reader, None)
        self.assertEqual(f["metadata"]["scenario_codes"], ["BC", "MC", "WC"])
        self.assertEqual(len(f["forecast_wc"]), len(f["forecast_bc"]))

    def test_export_has_one_sheet_per_scenario(self):
        f = self.generate()
        result = export_forecast(f, self.directory / "out.xlsx")
        self.assertEqual(result["errors"], [])
        book = openpyxl.load_workbook(result["path"])
        self.assertEqual(book.sheetnames, ["ForecastBC", "ForecastMC"])
        self.assertEqual(result["metadata"]["rows"], {"ForecastBC": len(f["forecast_bc"]), "ForecastMC": len(f["forecast_mc"])})
        self.assertEqual(list(preview_frames(f)), ["BC", "MC"])
        blob = (self.directory / "out.xlsx").read_bytes()
        single, errors = create_scenario_download(f, "mc", workbook=blob)
        self.assertEqual(errors, [])
        one = openpyxl.load_workbook(__import__("io").BytesIO(single))
        self.assertEqual(one.sheetnames, ["ForecastMC"])
        with self.assertRaises(ValueError):
            create_scenario_download(f, "WC", workbook=blob)

    def test_export_refuses_a_scenario_count_that_does_not_match(self):
        f = self.generate()
        f["forecast_wc"] = f["forecast_bc"].copy()   # WC hors des scénarios déclarés : ignoré, jamais exporté
        result = export_forecast(f, self.directory / "out.xlsx")
        self.assertEqual(result["errors"], [])
        self.assertEqual(openpyxl.load_workbook(result["path"]).sheetnames, ["ForecastBC", "ForecastMC"])


if __name__ == "__main__":
    unittest.main()
