"""Contrat de prédiction Forecast (T13), sans modifier les colonnes sources."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import pandas as pd


@dataclass(frozen=True)
class PredictionBundle:
    model_version: str
    method_by_client: pd.DataFrame
    delay_by_method: dict[str, float]


def _norm_status(s: pd.Series) -> pd.Series:
    return s.astype("string").str.strip().str.casefold()


def predict_forecast_rows(frame: pd.DataFrame, cutoff_date: str | pd.Timestamp, bundle: PredictionBundle, *, event_key: str = "event_id") -> pd.DataFrame:
    """Ajoute les sorties de prédiction; toutes les lignes originales sont conservées."""
    required = {"Source", "Payment status", "Invoice date", "client_id", event_key}
    missing = required - set(frame.columns)
    if missing:
        raise ValueError(f"colonnes absentes: {sorted(missing)}")
    out = frame.copy()
    cutoff = pd.Timestamp(cutoff_date)
    invoice_date = pd.to_datetime(out["Invoice date"], errors="coerce")
    eligible = (_norm_status(out["Source"]).eq("forecast") & _norm_status(out["Payment status"]).eq("unpaid") & invoice_date.gt(cutoff) & out[event_key].notna())
    methods = bundle.method_by_client.set_index("client_id") if "client_id" in bundle.method_by_client.columns else pd.DataFrame()
    method = out["client_id"].map(methods["prediction_method"] if "prediction_method" in methods else pd.Series(dtype="object")).fillna("B1_GLOBAL_MEDIAN")
    delays = method.map(bundle.delay_by_method).astype("float64")
    out["pred_Delay_P50"] = delays.where(eligible)
    out["pred_Date_payment_expected_P50"] = invoice_date + pd.to_timedelta(out["pred_Delay_P50"], unit="D")
    out["prediction_method"] = method.where(eligible)
    out["prediction_status"] = "NOT_ELIGIBLE"
    out.loc[eligible, "prediction_status"] = "ESTIMATED"
    out["prediction_confidence"] = out["prediction_status"].map({"ESTIMATED": "MEDIUM"}).fillna("NONE")
    out["prediction_cutoff_date"] = cutoff.normalize()
    out["model_version"] = bundle.model_version
    out["prediction_reason"] = ""
    # Toute ligne hors périmètre Forecast reçoit un statut explicite.
    # Cela distingue les historiques Legacy des lignes Forecast non éligibles.
    out.loc[~_norm_status(out["Source"]).eq("forecast"), "prediction_reason"] = "NOT_FORECAST"
    out.loc[~_norm_status(out["Source"]).eq("forecast"), "prediction_status"] = "OUT_OF_SCOPE"
    return out


def prediction_fingerprint(frame: pd.DataFrame) -> str:
    cols = [c for c in ("event_id", "pred_Date_payment_expected_P50", "prediction_method") if c in frame]
    payload = frame[cols].sort_values(cols).to_csv(index=False).encode()
    return hashlib.sha256(payload).hexdigest()


def export_predictions(frame: pd.DataFrame, path: str) -> None:
    """Exporte un résultat enrichi sans réécrire le fichier source."""
    from pathlib import Path
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.suffix.lower() == ".xlsx":
        frame.to_excel(target, index=False)
    elif target.suffix.lower() == ".csv":
        frame.to_csv(target, index=False)
    else:
        raise ValueError("format de sortie attendu: .xlsx ou .csv")



