"""Contrôles de cohérence sur le MRR v6 réel du directeur (clôture 08/2026).

Le Forecast.xlsx manuel date de chiffres antérieurs : il ne sert pas de référence ici
(la non-régression à 96 % reste rattachée à la v2, voir test_forecast_validation.py).

Fichier lu s'il est présent (test ignoré sinon), jamais copié dans le dépôt :
- OPENCELL_VALIDATION_MRR_V6 (défaut : Téléchargements/20260831_Opencell_MRR_v6.xlsx)
- OPENCELL_REFERENTIEL (défaut : emplacement configuré, puis Documents/Opencell/forecast_v2/)
"""
from collections import Counter, defaultdict
from datetime import date
import os
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from opencell.billing import mrr_controls
from opencell.billing.forecast_generator import generate_forecast
from opencell.billing.mrr_reader import load_mrr
from opencell.billing.referential import load_referential
from opencell.billing.resources import referential_path

MRR_V6 = Path(os.environ.get("OPENCELL_VALIDATION_MRR_V6",
                             Path.home() / "Downloads" / "20260831_Opencell_MRR_v6.xlsx"))
SCENARIOS = ("BC", "MC", "WC")
START = date(2026, 1, 1)   # décembre 2025 est une colonne d'ouverture
# Écarts d'étalement connus, dus aux données de la v6 (à arbitrer avec le directeur) :
# n°27 Fnac ES trimestriel : MRR à 0 dès janv. 2027 dans un trimestre facturé en déc. 2026 ;
# n°61 DEMOCLIENTAY annuel : MRR ramené à 0,33 € dès févr. 2027 après la facture de déc. 2026 ;
# n°62 DEMOCLIENTBA annuel : MRR porté de 9 000 à 17 000 en avril 2027, en cours de période.
KNOWN_COVERAGE_GAPS = {27, 61, 62}


def _referential_file():
    configured = os.environ.get("OPENCELL_REFERENTIEL")
    if configured:
        return Path(configured)
    return referential_path() or Path.home() / "Documents" / "Opencell" / "forecast_v2" / "referentiel_forecast.xlsx"


@unittest.skipUnless(MRR_V6.is_file(), "MRR v6 absent")
class V6ValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.reader = load_mrr(MRR_V6)
        ref_file = _referential_file()
        cls.referential = load_referential(ref_file) if ref_file.is_file() else None
        cls.forecast = generate_forecast(cls.reader, cls.referential)
        cls.coverage = {code: mrr_controls.coverage(cls.forecast, cls.reader, code) for code in SCENARIOS}

    @classmethod
    def tearDownClass(cls):
        meta = cls.forecast["metadata"]
        lines = [f"\nMRR v6 {MRR_V6.name} (clôture {str(meta.get('closing_month'))[:7]}) :"]
        for code in SCENARIOS:
            s = meta["scenarios"][code]
            cov = cls.coverage[code]
            amount = f"{float(s['total_ex_vat']):,.2f}".replace(",", " ").replace(".", ",")
            lines.append(f"  {code} : {s['generated_rows']} lignes, {amount} € HT ; étalement "
                         f"{cov['checked']} cellules, {len(cov['gaps'])} écarts (lignes "
                         f"{sorted({g['line'] for g in cov['gaps']})}), {len(cov['already_billed'])} mois déjà facturés")
        counts = Counter(w["code"] for w in cls.forecast["warnings"] if w.get("scenario") in (None, "BC"))
        lines.append(f"  alertes (BC) : {dict(counts)}")
        print("\n".join(lines), file=sys.stderr)

    def test_reader_is_valid_v6(self):
        self.assertEqual(self.reader["errors"], [])
        self.assertEqual(self.reader["metadata"]["format"], "v6")
        self.assertEqual(self.reader["metadata"]["closing_month"], "2026-08-01")
        data = self.reader["data"]
        for code in SCENARIOS:
            licences = data[(data.scenario == code) & (data.revenue_category == "Licensing")]
            self.assertEqual(licences.line_number.nunique(), 68)

    def test_rollforward_from_january_2026(self):
        for code in SCENARIOS:
            with self.subTest(scenario=code):
                self.assertEqual(mrr_controls.rollforward(self.reader, code, START), [])

    def test_detailed_closing_equals_summary_from_january_2026(self):
        for code in SCENARIOS:
            with self.subTest(scenario=code):
                self.assertEqual(mrr_controls.summary_closing(self.reader, code, START), [])
                # Colonne d'ouverture : la synthèse vaut 0 alors que le détail porte le solde (constaté, rapporté).
                december = mrr_controls.summary_closing(self.reader, code)
                self.assertEqual([g["month"] for g in december], [date(2025, 12, 1)])

    def test_revenue_by_customer_equals_licences_plus_services(self):
        for code in SCENARIOS:
            with self.subTest(scenario=code):
                self.assertEqual(mrr_controls.customer_revenue(self.reader, code), [])
                self.assertEqual(mrr_controls.services_total(self.reader, code), [])

    def test_generated_services_equal_non_recurring_total(self):
        self.assertEqual(self.forecast["errors"], [])
        for code in SCENARIOS:
            with self.subTest(scenario=code):
                self.assertEqual(mrr_controls.generated_services(self.forecast, self.reader, code), [])

    def test_billed_amount_spread_equals_closing_mrr(self):
        for code in SCENARIOS:
            with self.subTest(scenario=code):
                cov = self.coverage[code]
                self.assertGreater(cov["checked"], 1000)
                unexpected = {g["line"] for g in cov["gaps"]} - KNOWN_COVERAGE_GAPS
                self.assertEqual(unexpected, set(), "écarts d'étalement sur des lignes non documentées")

    def test_alerts_for_missing_start_dates(self):
        missing = {w["message"].split(" ")[1] for w in self.forecast["warnings"]
                   if w["code"] == "START_DATE_MISSING" and w.get("scenario") == "BC"}
        self.assertEqual(missing, {"n°15", "n°21", "n°27", "n°54"})


if __name__ == "__main__":
    unittest.main()
