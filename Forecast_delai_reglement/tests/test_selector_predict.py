import pandas as pd

from opencell_payment.predict import PredictionBundle, predict_forecast_rows
from opencell_payment.selector import select_method


def test_selector_excludes_test_and_falls_back_for_short_history():
    scores = pd.DataFrame([
        {"method": "RSF_P50", "mae_days": 1, "n_evaluated": 200, "split": "test"},
        {"method": "B3_CLIENT_MEDIAN", "mae_days": 12, "n_evaluated": 40, "split": "validation"},
    ])
    result = select_method({"history_count": 2}, scores)
    assert result["prediction_method"] == "B2_CATEGORY_MEDIAN"


def test_predict_only_forecast_unpaid_future_and_preserve_rows():
    frame = pd.DataFrame([
        {"event_id": "e1", "Source": "Forecast", "Payment status": "Unpaid", "Invoice date": "2026-10-15", "client_id": "c1"},
        {"event_id": "e2", "Source": "Legacy", "Payment status": "Unpaid", "Invoice date": "2026-10-15", "client_id": "c1"},
        {"event_id": "e3", "Source": "Forecast", "Payment status": "Paid", "Invoice date": "2026-10-15", "client_id": "c1"},
    ])
    bundle = PredictionBundle("T12-V1", pd.DataFrame({"client_id": ["c1"], "prediction_method": ["B3_CLIENT_MEDIAN"]}), {"B3_CLIENT_MEDIAN": 30.0})
    result = predict_forecast_rows(frame, "2026-09-30", bundle)
    assert len(result) == 3
    assert result.loc[0, "prediction_status"] == "ESTIMATED"
    assert result.loc[1, "prediction_status"] == "OUT_OF_SCOPE"
    assert pd.isna(result.loc[1, "pred_Date_payment_expected_P50"])
    assert result.loc[2, "prediction_status"] == "NOT_ELIGIBLE"
