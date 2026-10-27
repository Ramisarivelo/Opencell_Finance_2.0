"""Registre horodaté et suivi T15."""
from __future__ import annotations
from pathlib import Path
import pandas as pd


REQUIRED_COLUMNS = ("event_id", "prediction_cutoff_date", "pred_Date_payment_expected_P50", "prediction_method", "model_version")


def append_prediction_register(predictions: pd.DataFrame, path: str | Path) -> pd.DataFrame:
    missing = set(REQUIRED_COLUMNS) - set(predictions.columns)
    if missing:
        raise ValueError(f"colonnes de registre absentes: {sorted(missing)}")
    path = Path(path); path.parent.mkdir(parents=True, exist_ok=True)
    current = pd.read_csv(path) if path.exists() else pd.DataFrame(columns=list(REQUIRED_COLUMNS))
    new = predictions.loc[:, list(REQUIRED_COLUMNS)].copy(); new["recorded_at_utc"] = pd.Timestamp.utcnow().isoformat()
    result = pd.concat([current, new], ignore_index=True).drop_duplicates(subset=["event_id", "prediction_cutoff_date", "model_version"], keep="last")
    result.to_csv(path, index=False); return result
