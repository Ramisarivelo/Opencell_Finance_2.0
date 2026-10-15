"""Non-régression sur le Forecast validé à la main (clôture 08/2026).

Fichiers lus s'ils sont présents (test ignoré sinon) ; chemins surchargeables :
- OPENCELL_VALIDATION_MRR      (défaut : Documents/Opencell/20260831_Opencell_MRR v2.xlsx)
- OPENCELL_VALIDATION_FORECAST (défaut : Documents/Opencell/Forecast.xlsx)
- OPENCELL_REFERENTIEL         (défaut : emplacement configuré, puis Documents/Opencell/forecast_v2/)

Mesure : cellules client x mois (périodes postérieures à la clôture) dont l'écart est
d'au plus 1 €, et écart absolu cumulé rapporté au total du Forecast validé.
Référence au moment de l'intégration : BC 96,7 % et 47 277 € sur 9 646 322 €.
"""
from collections import defaultdict
from decimal import Decimal
import os
from pathlib import Path
import sys
import unittest

import openpyxl
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from opencell.billing.forecast_generator import generate_forecast
from opencell.billing.mrr_reader import load_mrr
from opencell.billing.referential import load_referential, norm
from opencell.billing.resources import referential_path

BASE = Path.home() / "Documents" / "Opencell"
MRR = Path(os.environ.get("OPENCELL_VALIDATION_MRR", BASE / "20260831_Opencell_MRR v2.xlsx"))
FORECAST = Path(os.environ.get("OPENCELL_VALIDATION_FORECAST", BASE / "Forecast.xlsx"))
SHEETS = {"BC": "Forecast BC", "MC": "Forecast MC", "WC": "Forecast WC"}
TOLERANCE = Decimal("1")
MIN_EXACT, MAX_GAP = 0.96, 0.01


def _referential_file():
    configured = os.environ.get("OPENCELL_REFERENTIEL")
    if configured:
        return Path(configured)
    return referential_path() or BASE / "forecast_v2" / "referentiel_forecast.xlsx"


def _manual(code, closing, aliases):
    book = openpyxl.load_workbook(FORECAST, read_only=True, data_only=True)
    try:
        rows = book[SHEETS[code]].iter_rows(values_only=True)
        header = list(next(rows))
        customer, start, amount = (header.index(c) for c in ("End customer", "Period start date", "Base Amount Ex VAT"))
        cells = defaultdict(Decimal)
        for row in rows:
            day = pd.Timestamp(row[start]) if row[start] is not None else None
            if day is None or day.to_period("M") <= pd.Period(closing, "M"):
                continue
            key = norm(row[customer])
            cells[(aliases.get(key, key), day.to_period("M"))] += Decimal(str(row[amount] or 0))
        return cells
    finally:
        book.close()


def reconcile(generated: pd.DataFrame, manual: dict, aliases: dict) -> dict:
    cells = defaultdict(Decimal)
    columns = ["End customer", "Period start date", "Base Amount Ex VAT"]
    for customer, start, amount in generated[columns].itertuples(index=False, name=None):
        key = norm(customer)
        cells[(aliases.get(key, key), pd.Timestamp(start).to_period("M"))] += amount
    keys = set(cells) | set(manual)
    gaps = {k: cells.get(k, Decimal(0)) - manual.get(k, Decimal(0)) for k in keys}
    total = sum(manual.values(), Decimal(0))
    by_client = defaultdict(Decimal)
    for (client, _), gap in gaps.items():
        by_client[client] += gap
    return dict(exact=sum(abs(g) <= TOLERANCE for g in gaps.values()) / len(gaps) if gaps else 1.0,
                abs_gap=sum((abs(g) for g in gaps.values()), Decimal(0)), total=total,
                generated=sum(cells.values(), Decimal(0)),
                clients={c: g for c, g in by_client.items() if abs(g) > TOLERANCE})


@unittest.skipUnless(MRR.is_file() and FORECAST.is_file() and _referential_file().is_file(),
                     "Classeurs de validation ou référentiel absents")
class ValidatedForecastTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.referential = load_referential(_referential_file())
        cls.reader = load_mrr(MRR)
        cls.forecast = generate_forecast(cls.reader, cls.referential)
        cls.closing = cls.forecast["metadata"]["closing_month"]
        cls.aliases = {norm(key[0]): norm(value.get("End customer")) for key, value in cls.referential.customers.items()
                       if value.get("End customer")}
        cls.report = {code: reconcile(cls.forecast[f"forecast_{code.lower()}"], _manual(code, cls.closing, cls.aliases),
                                      cls.aliases) for code in SHEETS}

    @classmethod
    def tearDownClass(cls):
        lines = [f"\nRapprochement avec {FORECAST.name} (clôture {cls.closing[:7]}) :"]
        def eur(value, sign=""):
            return f"{value:{sign},.2f}".replace(",", " ").replace(".", ",") + " €"
        for code, r in cls.report.items():
            lines.append(f"  {code} : {r['exact']:.1%} de cellules exactes, écart absolu {eur(r['abs_gap'])} "
                         f"sur {eur(r['total'])} ({r['abs_gap'] / r['total']:.2%}), généré {eur(r['generated'])}")
            lines.extend(f"      {client} : {eur(gap, '+')}" for client, gap in sorted(r["clients"].items()))
        print("\n".join(lines), file=sys.stderr)

    def test_inputs_are_valid(self):
        self.assertEqual(self.reader["errors"], [])
        self.assertEqual(self.referential.errors, [])
        self.assertEqual(self.closing, "2026-08-01")
        self.assertEqual(self.forecast["errors"], [])
        self.assertTrue(self.forecast["metadata"]["complete"])

    def test_base_case_matches_validated_forecast(self):
        report = self.report["BC"]
        self.assertGreaterEqual(report["exact"], MIN_EXACT)
        self.assertLessEqual(report["abs_gap"], report["total"] * Decimal(str(MAX_GAP)))

    def test_all_scenarios_stay_close(self):
        for code, report in self.report.items():
            with self.subTest(scenario=code):
                self.assertGreaterEqual(report["exact"], MIN_EXACT - 0.01)
                self.assertLessEqual(report["abs_gap"], report["total"] * Decimal(str(MAX_GAP)))


if __name__ == "__main__":
    unittest.main()
