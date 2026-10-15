from dataclasses import replace
from datetime import date
from decimal import Decimal

import pytest

from opencell.billing.mrr_input.schema import MRRInputRow
from opencell.billing.mrr_input.movement_operations import (
    MovementOperation, MovementOperationError, simulate_movement)


def series(amounts, scenario="BC", product="Licence"):
    months = [date(2026, 12, 1), date(2027, 1, 1), date(2027, 2, 1), date(2027, 3, 1)]
    return [MRRInputRow(scenario, "Client", "P", product, "Monthly", month, amount)
            for month, amount in zip(months, amounts)]


def op(**kwargs):
    return replace(MovementOperation("BC", "Client", "P", "Licence", "2027-01",
                                     "cancel", "Upsell", "future"), **kwargs)


def amounts(result):
    return [row.mrr for row in result.after_rows]


def test_cancel_january_preserves_march_upsell_and_other_series():
    source = series([100, 120, 120, 150]) + series([200, 220, 220, 250], "SF")
    original = list(source)
    result = simulate_movement(source, op())
    assert amounts(result) == [100, 100, 100, 130, 200, 220, 220, 250]
    assert source == original
    march = next(row for row in result.after_calculated if row.scenario == "BC" and row.period.month == 3)
    assert march.upsell == 30
    assert len(result.affected_periods) == 3
    assert all(row.bridge_gap == row.identity_gap == 0 for row in result.after_calculated)


@pytest.mark.parametrize("scope,end,expected", [
    ("month", None, [100, 100, 120, 150]),
    ("period", "2027-02", [100, 100, 100, 150]),
])
def test_limited_scope_reports_successor(scope, end, expected):
    result = simulate_movement(series([100, 120, 120, 150]), op(scope=scope, end_period=end))
    assert amounts(result) == expected
    assert any("compensatoire" in note for note in result.notes)
    assert any(change.period > result.affected_periods[-1] for change in result.changes)


def test_modify_uses_replacement_amount_not_extra_increment():
    result = simulate_movement(series([100, 120, 120, 150]), op(action="modify", amount="30,01"))
    assert result.delta == Decimal("10.01")
    assert amounts(result) == [100, Decimal("130.01"), Decimal("130.01"), Decimal("160.01")]


@pytest.mark.parametrize("frequency", ["Monthly", "Annual", "Semi-annual", "Quarterly"])
def test_frequency_is_series_attribute_not_amount_multiplier(frequency):
    source = series([100, 120, 120, 150]) + series([200, 220, 220, 250], "SF")
    result = simulate_movement(source, op(action="modify", amount=30, scope="month", frequency=frequency))
    assert amounts(result) == [100, 130, 120, 150, 200, 220, 220, 250]
    assert all(row.frequency == frequency for row in result.after_rows if row.scenario == "BC")
    assert all(row.frequency == "Monthly" for row in result.after_rows if row.scenario == "SF")


def test_delete_preserves_frequency():
    result = simulate_movement(series([100, 120, 120]), op(frequency="Annual"))
    assert all(row.frequency == "Monthly" for row in result.after_rows)


def test_unknown_frequency_refused():
    with pytest.raises(MovementOperationError, match="Fréquence"):
        simulate_movement(series([100, 120]), op(frequency="invalid"))


@pytest.mark.parametrize("movement,source,new_amount,expected", [
    ("New", [0, 0, 0, 0], 50, [0, 50, 50, 50]),
    ("Upsell", [100, 100, 100, 100], 20, [100, 120, 120, 120]),
    ("Downsell", [100, 100, 100, 100], -20, [100, 80, 80, 80]),
    ("Churn", [100, 100, 100, 100], -100, [100, 0, 0, 0]),
])
def test_add_each_type(movement, source, new_amount, expected):
    result = simulate_movement(series(source), op(action="add", movement=movement, amount=new_amount))
    assert amounts(result) == expected


@pytest.mark.parametrize("movement,source,expected", [
    ("New", [0, 100, 100, 130], [0, 0, 0, 30]),
    ("Downsell", [100, 80, 80, 90], [100, 100, 100, 110]),
    ("Churn", [100, 0, 0, 20], [100, 100, 100, 120]),
])
def test_cancel_other_types_reclassifies_when_needed(movement, source, expected):
    result = simulate_movement(series(source), op(movement=movement))
    assert amounts(result) == expected


def test_delete_is_ui_alias_for_cancel():
    result = simulate_movement(series([100, 120, 120, 150]),
                               op(action="delete", movement="Upsell", amount=None))
    assert amounts(result) == [100, 100, 100, 130]


def test_induced_negative_is_atomic():
    source = series([100, 120, 0, 50])
    original = list(source)
    with pytest.raises(MovementOperationError, match="négatif"):
        simulate_movement(source, op())
    assert source == original


@pytest.mark.parametrize("source", [series([100, None, 120]), series([100, -10]),
    series([100, 120]) * 2, [series([100, 120, 130])[i] for i in (0, 2)]])
def test_invalid_source_is_refused(source):
    with pytest.raises(MovementOperationError):
        simulate_movement(source, op())


@pytest.mark.parametrize("operation", [
    op(action="add", amount=20), op(movement="New"), op(action="modify", amount=-20),
    op(action="modify", amount=0), op(amount=10), op(scope="period"),
    op(scope="period", end_period="2028-01"), op(scope="period", end_period="2026-12"),
    op(scope="month", end_period="2027-02"), op(period="2028-01"),
    op(scenario="SF"), op(scope="unknown"), op(movement="Carry-over"),
    op(action="modify", amount="NaN"),
])
def test_invalid_request_is_refused(operation):
    with pytest.raises(MovementOperationError):
        simulate_movement(series([100, 120, 120, 150]), operation)


@pytest.mark.parametrize("movement,amount", [("New", 20), ("Churn", -20), ("Downsell", -100)])
def test_incoherent_type_is_refused(movement, amount):
    with pytest.raises(MovementOperationError, match="incompatible"):
        simulate_movement(series([100, 100]), op(action="add", movement=movement, amount=amount))


def test_explicit_opening_preserved_and_month_normalized():
    source = [replace(series([120])[0], opening_mrr=100)]
    result = simulate_movement(source, op(period="2026-12-15"))
    assert amounts(result) == [100]
    assert result.after_rows[0].opening_mrr == 100
    assert result.operation.period == date(2026, 12, 1)


def test_unrelated_product_is_not_modified():
    source = series([100, 120, 120, 150]) + series([10, 10, 10, 10], product="Autre")
    result = simulate_movement(source, op())
    assert amounts(result)[4:] == [10, 10, 10, 10]
