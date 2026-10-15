from decimal import Decimal
from opencell.billing.mrr_input import OpeningConvention, calculate_mrr

def row(month, amount, *, scenario="BC", opening=None, product="Produit", frequency="Monthly"):
    return {"scenario": scenario, "client": "Client A", "project_code": "PROJ-1", "product": product,
            "frequency": frequency, "period": month, "mrr": amount, "opening_mrr": opening}

def test_stable_new_upsell_downsell_and_churn():
    result = calculate_mrr([row("2026-01", "100", opening="0"), row("2026-02", "100"), row("2026-03", "150"), row("2026-04", "60"), row("2026-05", "0"), row("2026-06", "60")])
    assert result.valid
    assert [(r.new_mrr, r.upsell, r.downsell, r.churn) for r in result.rows] == [(Decimal("100.00"), Decimal("0.00"), Decimal("0.00"), Decimal("0.00")), (Decimal("0.00"), Decimal("0.00"), Decimal("0.00"), Decimal("0.00")), (Decimal("0.00"), Decimal("50.00"), Decimal("0.00"), Decimal("0.00")), (Decimal("0.00"), Decimal("0.00"), Decimal("-90.00"), Decimal("0.00")), (Decimal("0.00"), Decimal("0.00"), Decimal("0.00"), Decimal("-60.00")), (Decimal("60.00"), Decimal("0.00"), Decimal("0.00"), Decimal("0.00"))]
    assert all(r.bridge_gap == 0 and r.identity_gap == 0 for r in result.rows)

def test_reference_opening_does_not_create_new():
    result = calculate_mrr([row("2026-01", "100")], opening_convention=OpeningConvention.REFERENCE)
    assert result.valid and result.rows[0].previous_mrr == Decimal("100.00") and result.rows[0].new_mrr == 0

def test_scenarios_are_independent():
    result = calculate_mrr([row("2026-01", "100", scenario="BC"), row("2026-01", "250", scenario="MC")])
    assert result.valid and {r.scenario: r.new_mrr for r in result.rows} == {"BC": Decimal("100.00"), "MC": Decimal("250.00")}

def test_missing_month_duplicate_and_empty_are_blocking():
    result = calculate_mrr([row("2026-01", "100"), row("2026-03", "90"), row("2026-03", "90"), row("2026-04", "")])
    assert {issue.code for issue in result.issues} >= {"MISSING_PERIOD", "DUPLICATE_PERIOD", "MISSING_MRR"}
    assert not result.valid

def test_decimal_and_european_amounts_are_exact():
    result = calculate_mrr([row("01/2026", "1.234,56", opening="0")])
    assert result.valid and result.rows[0].mrr == Decimal("1234.56")
