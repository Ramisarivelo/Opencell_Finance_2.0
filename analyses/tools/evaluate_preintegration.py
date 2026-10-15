"""Benchmark reproductible du moteur futur contre la baseline PIT.

Usage depuis la racine du depot :
    .venv\\Scripts\\python analyses/tools/evaluate_preintegration.py

Le mode ``allow_observed_future`` est volontairement reserve au scoring
retrospectif. Il ne doit jamais etre utilise par l'application.
"""
from __future__ import annotations
import json
import sys
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from prediction import cutoff as ct  # noqa: E402


def run() -> dict:
    data = pd.read_parquet(ROOT / "data/processed/survival_dataset.parquet")
    data["Invoice_Date"] = pd.to_datetime(data["Invoice_Date"], errors="coerce")
    data["Date_Paid"] = pd.to_datetime(data["Date_Paid"], errors="coerce")
    rows = []
    for cutoff in pd.date_range("2024-01-31", "2025-12-31", freq="ME"):
        end = cutoff + pd.Timedelta(days=180)
        future = data[(data.Invoice_Date > cutoff) & (data.Invoice_Date <= end)].copy()
        if future.empty:
            continue
        end_ts = pd.Timestamp(end)
        cfg = ct.CutoffPredictionConfig(
            year=cutoff.year, month=cutoff.month,
            end_year=end_ts.year, end_month=end_ts.month, end_day=end_ts.day,
            allow_observed_future=True,
        )
        pred = ct.predict_for_cutoff(data, cfg, future_invoices=future)["predictions"]
        if pred.empty:
            continue
        joined = pred.merge(
            future[["Invoice_ID", "Invoice_Date", "Date_Paid", "End_Customer"]],
            on="Invoice_ID", suffixes=("", "_source"),
        )
        joined["Invoice_Date"] = pd.to_datetime(joined["Invoice_Date_source"])
        joined["Date_Paid"] = pd.to_datetime(joined["Date_Paid"])
        joined["actual_delay"] = (joined.Date_Paid - joined.Invoice_Date).dt.days
        joined["scored"] = joined.Date_Paid.notna() & (joined.Date_Paid <= end_ts)
        joined["cutoff"] = cutoff.date().isoformat()
        rows.append(joined)
    all_rows = pd.concat(rows, ignore_index=True)
    scored = all_rows[all_rows.scored & all_rows.actual_delay.notna()].copy()
    scored["model_error"] = (scored.Predicted_Delay_Days - scored.actual_delay).abs()
    medians = []
    for _, row in scored.iterrows():
        hist = data[(data.Invoice_Date <= pd.Timestamp(row.cutoff)) & data.Date_Paid.notna() & (data.Date_Paid <= pd.Timestamp(row.cutoff))]
        cust = hist[hist.End_Customer.eq(row.End_Customer)]
        delays = (cust.Date_Paid - cust.Invoice_Date).dt.days.dropna()
        global_delays = (hist.Date_Paid - hist.Invoice_Date).dt.days.dropna()
        medians.append(float(delays.median()) if len(delays) else float(global_delays.median()))
    scored["baseline_error"] = (pd.Series(medians, index=scored.index) - scored.actual_delay).abs()
    result = {
        "rows_all": int(len(all_rows)), "paid_scored": int(len(scored)),
        "censored_or_unpaid": int(len(all_rows) - len(scored)),
        "model_mae": float(scored.model_error.mean()),
        "baseline_client_median_mae": float(scored.baseline_error.mean()),
        "model_minus_baseline_mae": float(scored.model_error.mean() - scored.baseline_error.mean()),
    }
    out = ROOT / "data/outputs/preintegration_20260928"
    out.mkdir(parents=True, exist_ok=True)
    all_rows.to_csv(out / "walkforward_t1_reproducible.csv", index=False)
    (out / "walkforward_t1_reproducible_summary.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


if __name__ == "__main__":
    print(json.dumps(run(), indent=2))
