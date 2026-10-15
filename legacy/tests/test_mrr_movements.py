from datetime import date
from decimal import Decimal

from opencell.billing.mrr_input import MRRInputRow
from opencell.billing.mrr_input.movements import movement_report


def rows(values, scenario="BC"):
    return [MRRInputRow(scenario, "Client", "P", "Licence", "Monthly",
                        date(2027, index + 1, 1), value)
            for index, value in enumerate(values)]


def test_all_movements_are_signed_and_stable_month_is_absent():
    report, issues = movement_report(rows([100, 120, 120, 90, 0]))
    assert not issues
    assert report["Mouvement"].tolist() == ["New", "Upsell", "Downsell", "Churn"]
    assert report["Montant (€)"].tolist() == [100, 20, -30, -90]
    assert report["Mois"].tolist() == [date(2027, m, 1) for m in (1, 2, 4, 5)]


def test_scenarios_are_independent_and_inputs_preserved():
    source = rows([100, 120]) + rows([200, 200], "SF")
    before = list(source)
    report, issues = movement_report(source)
    assert not issues
    assert source == before
    assert len(report[report["Scénario"] == "SF"]) == 1
    assert report.loc[report["Mouvement"] == "Upsell", "Montant (€)"].sum() == 20


def test_explicit_opening_and_cents():
    report, issues = movement_report([
        MRRInputRow("BC", "C", "P", "L", "Monthly", date(2027, 1, 1), "100.01", "100")])
    assert not issues
    assert report.iloc[0]["Mouvement"] == "Upsell"
    assert report.iloc[0]["Montant (€)"] == Decimal("0.01")


def test_invalid_inputs_do_not_publish_misleading_movements():
    for source in (rows([100, None, 120]), rows([100, -1]), rows([100]) * 2,
                   [rows([100, 120, 150])[i] for i in (0, 2)]):
        report, issues = movement_report(source)
        assert report.empty
        assert any(issue.blocking for issue in issues)


def test_empty_and_zero_inputs_are_not_movements():
    for source in ([], rows([0, 0])):
        report, issues = movement_report(source)
        assert report.empty
        assert not issues
