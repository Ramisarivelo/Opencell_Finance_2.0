import pandas as pd
from app import eligible_forecast


def test_forecast_cutoff_filter_preserves_columns():
    frame = pd.DataFrame({
        "Source": ["Forecast", "Forecast", "Legacy"],
        "Payment status": ["Unpaid", "Paid", "Unpaid"],
        "Invoice date": ["2026-10-01", "2026-10-01", "2026-11-01"],
        "Revenue sub-category": ["A", "B", "C"],
    })
    result = eligible_forecast(frame, pd.Timestamp("2026-09-30"))
    assert len(result) == 1
    assert list(result.columns) == list(frame.columns)
