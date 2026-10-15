from dataclasses import replace
from decimal import Decimal
import pytest
from opencell.billing.mrr_input import MRRInputRow
from opencell.billing.mrr_input.comparison import compare_mrr, comparison_scope, AMOUNTS
from opencell.billing.mrr_input.movement_operations import MovementOperation, simulate_movement


def rows(values, scenario="BC", client="Alpiq"):
    return [MRRInputRow(scenario, client, "P", "Licence", "Monthly", f"2026-{i:02d}", value).normalized()
            for i, value in enumerate(values, 1)]


@pytest.mark.parametrize("action,values,amount", [("add", [100, 100, 100], 20),
    ("modify", [100, 120, 120], 30), ("cancel", [100, 120, 120], None)])
def test_all_operations_reconcile_and_include_compensatory_month(action, values, amount):
    original = rows(values) + rows([200, 200, 200], "SF")
    operation = MovementOperation("BC", "Alpiq", "P", "Licence", "2026-02", action, "Upsell", "month", amount)
    simulation = simulate_movement(original, operation)
    summary, detail, issues = compare_mrr(original, simulation.after_rows)
    assert not issues
    assert set(detail["Scénario"]) == {"BC"}
    assert {d.month for d in detail["Mois"]} == {2, 3}
    for _, total in summary.iterrows():
        selected = comparison_scope(detail, total["Scénario"], total["Mois"], total["Indicateur"])
        for column in AMOUNTS:
            assert selected[column].sum() == total[column]


def test_new_clients_and_frequency_only_changes():
    new = rows([1000], client="Alpiq") + rows([1000], client="Babuillo") + rows([1000], client="Rakoto")
    summary, detail, issues = compare_mrr([], new)
    assert not issues
    assert summary.loc[summary.Indicateur == "New", "Proposé (€)"].iloc[0] == Decimal(3000)
    assert set(detail.Statut) == {"Ajoutée"}
    summary, detail, issues = compare_mrr(new, [replace(r, frequency="Annual") for r in new])
    assert not issues and not detail.empty
    assert all(detail["Écart (€)"] == 0)
    assert set(detail["Fréquence proposée"]) == {"Annual"}


def test_missing_not_treated_as_zero_and_noop():
    summary, detail, issues = compare_mrr([], rows([None]))
    assert issues and summary.empty and detail.empty
    summary, detail, issues = compare_mrr(rows([100]), rows([100]))
    assert not issues and summary.empty and detail.empty


def test_preview_ui_filters_scope_without_mutation():
    from streamlit.testing.v1 import AppTest
    app = AppTest.from_string('''
from opencell.ui.mrr_manager import _render_comparison
from opencell.billing.mrr_input import MRRInputRow
after = [MRRInputRow(s, c, "P", "Licence", "Monthly", m, a)
         for s in ["BC", "SF"] for c in ["Alpiq", "Rakoto"]
         for m, a in [("2026-01", 100), ("2026-02", 120)]]
_render_comparison([], after, key_prefix="test")
''').run(timeout=20)
    assert not app.exception
    assert len(app.tabs) == 2
    assert len(app.get("popover")) == 5
    app.selectbox(key="test_scenario").set_value("SF").run()
    app.selectbox(key="test_period").select_index(1).run()
    app.multiselect(key="test_filter_Client").set_value(["Rakoto"]).run()
    assert not app.exception
    for table in app.dataframe:
        assert set(table.value["Scénario"]) == {"SF"}
        assert {d.month for d in table.value["Mois"]} == {2}
    assert set(app.dataframe[-1].value["Client"]) == {"Rakoto"}
    assert set(app.dataframe[1].value["Client"]) == {"Alpiq", "Rakoto"}
