"""Règles du moteur sur des lignes MRR synthétiques.

Les neuf premiers tests sont ceux du prototype forecast_v2 (test_engine.py), portés
sans changement de données ni d'assertions ; les suivants couvrent les contraintes du
dépôt (Decimal, statuts, traçabilité, référentiel, services, hors MRR).
"""
import datetime as dt
from decimal import Decimal
from pathlib import Path
import sys
import unittest

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from opencell.billing.forecast_engine import MOVEMENTS, MrrLine, ScenarioData, generate_scenario
from opencell.billing.referential import Referential, Regime

D = dt.date
MONTHS = [D(2025, 12, 1)] + [D(y, m, 1) for y in (2026, 2027) for m in range(1, 13)]
CLOSING = D(2026, 8, 1)
CLIENT = {"Client v2": "Client", "End customer": "Client", "Billable customer": "Client SA",
          "VAT rate": Decimal("0.2"), "Délai paiement (j)": 45, "Revenue category": "License"}


def line(customer="Client", sub="Advanced Support", mode="Monthly", closing=None, movements=None,
         renewal=None, billing_start=None, deal="Backlog", code="SUCLI-FR-XXX", row=10):
    closing = closing or {}
    values = {m: Decimal(str(closing.get(m, 0))) for m in MONTHS}
    mv = {t: {m: Decimal(0) for m in MONTHS} for t in MOVEMENTS}
    for (t, m), v in (movements or {}).items():
        mv[t][m] = Decimal(str(v))
    opening, prev = {}, Decimal(0)
    for m in MONTHS:
        opening[m] = prev if m != MONTHS[0] else values[m] - sum(mv[t][m] for t in MOVEMENTS)
        prev = values[m]
    cells = {m: {"Closing": (f"id-{row}-{m:%Y%m}", f"X{row}", row)} for m in MONTHS}
    return MrrLine("BC", "2608_BaseCase", row, customer, deal, code, "Projet", sub, mode, renewal, billing_start,
                   closing=values, opening=opening, movements=mv, cells=cells)


def flat(amount, start=MONTHS[0], end=MONTHS[-1]):
    return {m: amount for m in MONTHS if start <= m <= end}


def run(*lines, ref=None, services=None, allow_incomplete=True, delays=({}, None), scenario="BC"):
    sc = ScenarioData(scenario, "2608_BaseCase", MONTHS, list(lines), services or {})
    rows, decisions, alerts = generate_scenario(sc, CLOSING, ref or Referential(), delays=delays,
                                                allow_incomplete=allow_incomplete)
    return pd.DataFrame(rows), alerts, pd.DataFrame(decisions)


def referential(**extra):
    ref = Referential(customers={("client", None): dict(CLIENT)})
    for key, value in extra.items():
        setattr(ref, key, value)
    return ref


# --------------------------------------------------------------------------- prototype

class MonthlyTest(unittest.TestCase):
    def test_monthly_invoice_first_of_month_after_closing(self):
        df, _, _ = run(line(closing=flat(1000)))
        self.assertEqual(len(df), 16)                       # sept. 2026 -> déc. 2027
        self.assertEqual(df["Period start date"].min(), D(2026, 9, 1))
        self.assertTrue((df["Invoice date"] == df["Period start date"]).all())
        self.assertTrue((df["Accrual date"] == df["Period start date"]).all())
        self.assertEqual(df.loc[0, "Period end date"], D(2026, 9, 30))
        self.assertTrue((df["Sales status"] == "Carry-over").all())


class AnchorTest(unittest.TestCase):
    def test_billing_start_date_wins_over_renewal_date(self):
        ln = line(mode="Annual", closing=flat(1000), renewal=D(2024, 10, 1), billing_start=D(2025, 1, 1))
        df, _, _ = run(ln)
        self.assertEqual(list(df["Period start date"]), [D(2027, 1, 1)])
        self.assertEqual(df.loc[0, "Base Amount Ex VAT"], 12000)
        self.assertEqual(df.loc[0, "Period end date"], D(2027, 12, 31))

    def test_renewal_day_is_kept(self):
        df, _, _ = run(line(mode="Annual", closing=flat(10800), renewal=D(2024, 12, 15)))
        self.assertEqual(list(df["Invoice date"]), [D(2026, 12, 15), D(2027, 12, 15)])
        self.assertEqual(df.loc[0, "Period end date"], D(2027, 12, 14))

    def test_new_line_without_date_uses_first_mrr_month(self):
        ln = line(mode="Semi-annual", closing=flat(2000, start=D(2026, 12, 1)),
                  movements={("New", D(2026, 12, 1)): 2000})
        df, alerts, _ = run(ln)
        df = df.sort_values("Invoice date").reset_index(drop=True)
        self.assertEqual(list(df["Invoice date"]), [D(2026, 12, 1), D(2027, 6, 1), D(2027, 12, 1)])
        self.assertEqual(df.loc[0, "Base Amount Ex VAT"], 12000)
        self.assertEqual(df.loc[0, "Sales status"], "New")
        self.assertEqual(df.loc[1, "Sales status"], "Carry-over")   # nouvel exercice
        self.assertEqual(sum("sans date de début de facturation" in a["message"] for a in alerts), 1)


class ReferentialTest(unittest.TestCase):
    def ref(self, *regimes):
        ref = Referential()
        ref.billing[("client", "SUCLI-FR-XXX", "advanced support", None, None)] = list(regimes)
        return ref

    def test_split_annual_part_and_monthly_rest(self):
        ref = self.ref(Regime("Annual", D(2026, 11, 1), part=Decimal(18000)))
        df, _, _ = run(line(closing=flat(24000)), ref=ref)
        nov = df[df["Period start date"] == D(2026, 11, 1)]["Base Amount Ex VAT"].sum()
        dec = df[df["Period start date"] == D(2026, 12, 1)]["Base Amount Ex VAT"].sum()
        self.assertEqual(nov, 18000 * 12 + 6000)
        self.assertEqual(dec, 6000)

    def test_regime_change_over_time(self):
        ref = self.ref(Regime("Annual", D(2026, 2, 1)), Regime("Monthly", None, start=D(2027, 2, 1)))
        df, _, _ = run(line(closing=flat(9000)), ref=ref)
        self.assertEqual(df["Period start date"].min(), D(2027, 2, 1))
        self.assertEqual(len(df), 11)

    def test_before_first_dated_regime_line_keeps_v2_mode(self):
        ref = self.ref(Regime("Annual", D(2027, 1, 1), start=D(2027, 1, 1), part=Decimal(8440)))
        ln = line(closing={**flat(10000, end=D(2026, 12, 1)), **flat(18440, start=D(2027, 1, 1))},
                  movements={("Upsell", D(2027, 1, 1)): 8440})
        df, _, _ = run(ln, ref=ref)
        self.assertEqual(df[df["Period start date"] == D(2026, 9, 1)]["Base Amount Ex VAT"].sum(), 10000)
        self.assertAlmostEqual(float(df[df["Period start date"] == D(2027, 1, 1)]["Base Amount Ex VAT"].sum()),
                               10000 + 8440 * 12, places=2)


class StatusTest(unittest.TestCase):
    def test_reclassification_between_lines_stays_carry_over(self):
        old = line(sub="Licence Entreprise", closing=flat(6000, end=D(2026, 8, 1)),
                   movements={("Upsell", D(2026, 9, 1)): -6000})
        new = line(sub="License SaaS", closing={**flat(0, end=D(2026, 8, 1)), **flat(11000, start=D(2026, 9, 1))},
                   movements={("Upsell", D(2026, 9, 1)): 11000}, row=11)
        df, _, _ = run(old, new)
        sep = df[df["Period start date"] == D(2026, 9, 1)].set_index("Sales status")["Base Amount Ex VAT"]
        self.assertEqual(sep.to_dict(), {"Carry-over": 6000, "Upsell": 5000})

    def test_carry_over_resets_each_fiscal_year(self):
        ln = line(closing={**flat(1000, end=D(2026, 9, 1)), **flat(1500, start=D(2026, 10, 1))},
                  movements={("Upsell", D(2026, 10, 1)): 500})
        df, _, _ = run(ln)
        oct26 = df[df["Period start date"] == D(2026, 10, 1)].set_index("Sales status")["Base Amount Ex VAT"]
        jan27 = df[df["Period start date"] == D(2027, 1, 1)].set_index("Sales status")["Base Amount Ex VAT"]
        self.assertEqual(oct26.to_dict(), {"Carry-over": 1000, "Upsell": 500})
        self.assertEqual(jan27.to_dict(), {"Carry-over": 1500})


# --------------------------------------------------------------------------- dépôt

class DecisionAndTraceTest(unittest.TestCase):
    def test_amounts_are_decimal_cents_and_vat_from_referential(self):
        df, _, decisions = run(line(closing=flat("1000.004")), ref=referential())
        row = df.iloc[0]
        self.assertIsInstance(row["Base Amount Ex VAT"], Decimal)
        self.assertEqual(row["Base Amount Ex VAT"], Decimal("1000.00"))
        self.assertEqual(row["Amount VAT"], Decimal("200.00"))
        self.assertEqual(row["Amount Inc VAT"], Decimal("1200.00"))
        self.assertEqual(row["Billable customer"], "Client SA")
        self.assertEqual(row["Date payment expected"], D(2026, 9, 1) + dt.timedelta(days=45))
        self.assertEqual(row["status"], "READY")
        self.assertEqual(set(decisions["status"]), {"READY"})

    def test_source_refs_keep_cell_and_anchor_origin(self):
        df, _, _ = run(line(mode="Annual", closing=flat(1000), renewal=D(2024, 12, 15)), ref=referential())
        refs = df.iloc[0]["source_refs"]
        self.assertEqual(refs[0], dict(source_id="id-10-202612", sheet="2608_BaseCase", row=10, cell="X10", role="Closing",
                                       line=None))
        self.assertEqual(refs[1], dict(role="Ancrage", origin="Annual renewal date (MRR)", date="2024-12-15"))
        self.assertEqual(df.iloc[0]["anchor_origin"], "Annual renewal date (MRR)")

    def test_statuses_not_due_no_amount_and_unknown_mode(self):
        annual = line(mode="Annual", closing=flat(1000, end=D(2027, 6, 1)), renewal=D(2024, 12, 1))
        unknown = line(mode="Biweekly", closing=flat(500), row=11, code="SUOTH-FR-XXX")
        _, _, decisions = run(annual, unknown, ref=referential())
        annual_status = decisions[decisions["project_code"] == "SUCLI-FR-XXX"].set_index("period")["status"]
        self.assertEqual(annual_status[D(2026, 12, 1)], "READY")
        self.assertEqual(annual_status[D(2026, 11, 1)], "NOT_DUE")
        self.assertEqual(annual_status[D(2027, 7, 1)], "NO_AMOUNT")
        self.assertEqual(set(decisions[decisions["project_code"] == "SUOTH-FR-XXX"]["status"]), {"BLOCKED"})

    def test_missing_vat_is_alert_in_ht_mode_and_blocking_in_strict_mode(self):
        ref = referential()
        ref.customers[("client", None)]["VAT rate"] = None
        df, _, _ = run(line(closing=flat(1000)), ref=ref)
        self.assertEqual(set(df["status"]), {"INCOMPLETE"})
        self.assertTrue(df["Amount VAT"].isna().all() and df["Amount Inc VAT"].isna().all())
        self.assertIn("taux de TVA absent", df.iloc[0]["alerts"])
        df, _, decisions = run(line(closing=flat(1000)), ref=ref, allow_incomplete=False)
        self.assertEqual(set(df["status"]), {"BLOCKED"})
        self.assertEqual(set(decisions["status"]), {"BLOCKED"})

    def test_unknown_customer_never_invents_billable_customer(self):
        df, _, _ = run(line(closing=flat(1000)))
        self.assertTrue(df["Billable customer"].isna().all())
        self.assertTrue(df["VAT rate"].isna().all())
        self.assertIn("client absent du référentiel", df.iloc[0]["alerts"])

    def test_delay_falls_back_to_history_with_alert(self):
        ref = referential()
        ref.customers[("client", None)]["Délai paiement (j)"] = None
        df, _, _ = run(line(closing=flat(1000)), ref=ref, delays=({"client": 60}, 71))
        self.assertEqual(df.iloc[0]["Date payment expected"], D(2026, 9, 1) + dt.timedelta(days=60))
        self.assertEqual(df.iloc[0]["status"], "INCOMPLETE")
        self.assertIn("délai moyen historique", df.iloc[0]["alerts"])
        df, _, _ = run(line(closing=flat(1000)), ref=ref)
        self.assertIsNone(df.iloc[0]["Date payment expected"])

    def test_only_periods_after_closing_are_generated(self):
        df, _, decisions = run(line(closing=flat(1000)))
        self.assertTrue((df["Period start date"] > CLOSING).all())
        self.assertTrue((decisions["period"] > CLOSING).all())

    def test_scenario_specific_regime(self):
        ref = referential()
        ref.billing[("client", "SUCLI-FR-XXX", "advanced support", None, "MC")] = [Regime("Annual", D(2025, 12, 1))]
        bc, _, _ = run(line(closing=flat(1000)), ref=ref, scenario="BC")
        mc, _, _ = run(line(closing=flat(1000)), ref=ref, scenario="MC")
        self.assertEqual(len(bc), 16)
        self.assertEqual(list(mc["Period start date"]), [D(2026, 12, 1), D(2027, 12, 1)])


class ServicesAndExtraTest(unittest.TestCase):
    def test_professional_services_monthly_with_year_in_project(self):
        ref = referential(services={"client": {"Client v2": "Client", "Short code": "SECLI", "Long code": "SECLI-PS",
                                               "Project": "Prestations {année}", "Deal status": "Open"}})
        services = {"Client": {D(2026, 9, 1): (Decimal("2500"), dict(sheet="2608_BaseCase", cell="S700", row=700,
                                                                     role="Professional Services")),
                               D(2027, 1, 1): (Decimal("1000"), None)}}
        df, _, _ = run(ref=ref, services=services)
        self.assertEqual(list(df["Project"]), ["Prestations 2026", "Prestations 2027"])
        self.assertEqual(list(df["Revenue category"]), ["Services", "Services"])
        self.assertEqual(df.iloc[0]["Period end date"], D(2026, 9, 30))
        self.assertEqual(df.iloc[0]["Sales status"], "Upsell")
        self.assertEqual(df.iloc[0]["source_refs"][0]["cell"], "S700")

    def test_services_missing_from_referential_is_flagged(self):
        services = {"Client": {D(2026, 9, 1): (Decimal("100"), None)}}
        df, _, _ = run(ref=referential(), services=services)
        self.assertEqual(df.iloc[0]["status"], "INCOMPLETE")
        self.assertIn("onglet Services", df.iloc[0]["alerts"])

    def test_extra_lines_follow_dates_and_scenario(self):
        extra = [{"Client v2": "Client", "Long code": "SUCLI-FR-LOC", "Project": "Locaux", "Revenue category": "Other",
                  "Montant mensuel": Decimal("850"), "Du": D(2026, 10, 1), "Au": D(2026, 12, 31), "Scénario": None,
                  "_row": 2},
                 {"Client v2": "Client", "Montant mensuel": Decimal("1"), "Du": None, "Au": None, "Scénario": "MC", "_row": 3}]
        df, _, _ = run(ref=referential(extra_lines=extra))
        self.assertEqual(list(df["Period start date"]), [D(2026, 10, 1), D(2026, 11, 1), D(2026, 12, 1)])
        self.assertEqual(set(df["Base Amount Ex VAT"]), {Decimal("850.00")})
        self.assertEqual(df.iloc[0]["Short code"], "SUCLI")


if __name__ == "__main__":
    unittest.main()
