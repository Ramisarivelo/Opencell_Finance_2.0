"""Page Streamlit finale Opencell: extraction locale Fact_Revenue, aperçu et export.

L'application ne modifie jamais la source. Le chemin du projet peut être fourni
par OPENCELL_PROJECT_ROOT; par défaut il pointe vers le dépôt indiqué dans la
spécification.
"""
from __future__ import annotations

import os
from pathlib import Path
from io import BytesIO
import pandas as pd
import streamlit as st

PROJECT_ROOT = Path(os.getenv("OPENCELL_PROJECT_ROOT", r"C:\Environnement_python_data_science\Forecast_delai_reglement"))
POWERBI_FILE = PROJECT_ROOT / "data" / "raw" / "powerbi" / "Fact_Revenue.parquet"
MODEL_FILE = PROJECT_ROOT / "data" / "models" / "production" / "production_bundle.pkl"


@st.cache_data(show_spinner=False)
def load_fact_revenue(path: str) -> pd.DataFrame:
    frame = pd.read_parquet(path)
    frame.columns = [str(c).strip() for c in frame.columns]
    return frame


def _find(frame: pd.DataFrame, *names: str) -> str | None:
    lookup = {str(c).casefold(): c for c in frame.columns}
    for name in names:
        if name.casefold() in lookup:
            return lookup[name.casefold()]
    return None


def eligible_forecast(frame: pd.DataFrame, cutoff: pd.Timestamp) -> pd.DataFrame:
    source = _find(frame, "Source")
    status = _find(frame, "Payment status", "Payment_Status")
    invoice = _find(frame, "Invoice date", "Invoice_Date")
    if not all((source, status, invoice)):
        raise ValueError("Colonnes nécessaires absentes: Source, Payment status, Invoice date")
    dates = pd.to_datetime(frame[invoice], errors="coerce")
    mask = (frame[source].astype("string").str.strip().str.casefold().eq("forecast")
            & frame[status].astype("string").str.strip().str.casefold().eq("unpaid")
            & dates.gt(cutoff))
    return frame.loc[mask].copy()


def predict_with_bundle(frame: pd.DataFrame, cutoff: pd.Timestamp) -> pd.DataFrame:
    """Adaptateur isolé: le bundle de production reste optionnel et explicite."""
    result = frame.copy()
    invoice = _find(result, "Invoice date", "Invoice_Date")
    result["Predicted payment date"] = pd.NaT
    result["Predicted payment delay days"] = pd.NA
    result["Prediction method"] = "UNAVAILABLE"
    result["Prediction status"] = "REVIEW"
    result["Prediction cutoff date"] = cutoff
    result["Model version"] = "production_bundle_pending_validation"
    if MODEL_FILE.exists():
        # Le contrat final doit être branché sur src/src/prediction/final_pipeline.py
        # après validation Python; aucune prédiction silencieuse n'est produite ici.
        result["Prediction status"] = "BUNDLE_DETECTED_REQUIRES_ADAPTER"
    return result


def excel_bytes(frame: pd.DataFrame) -> bytes:
    buffer = BytesIO()
    with pd.ExcelWriter(buffer, engine="openpyxl") as writer:
        frame.to_excel(writer, index=False, sheet_name="Predictions")
    return buffer.getvalue()


st.set_page_config(page_title="Opencell — prévision de règlement", layout="wide")
st.title("Opencell — Prévision de la date de paiement")
cutoff_month = st.selectbox("Mois de clôture", pd.period_range("2024-01", "2026-12", freq="M").astype(str)[::-1])
cutoff = pd.Period(cutoff_month, freq="M").end_time.normalize()
uploaded = st.file_uploader("Charger une extraction Fact_Revenue (facultatif)", type=["parquet", "xlsx", "csv"])
if uploaded:
    if uploaded.name.endswith(".parquet"):
        data = pd.read_parquet(uploaded)
    elif uploaded.name.endswith(".xlsx"):
        data = pd.read_excel(uploaded)
    else:
        data = pd.read_csv(uploaded)
else:
    data = load_fact_revenue(str(POWERBI_FILE)) if POWERBI_FILE.exists() else None
if data is None:
    st.warning("Aucune extraction disponible. Chargez Fact_Revenue.parquet.")
else:
    st.subheader("Aperçu de l'extraction")
    st.write({"lignes": len(data), "colonnes": len(data.columns), "clôture": str(cutoff.date())})
    st.dataframe(data.head(50), use_container_width=True)
    try:
        eligible = eligible_forecast(data, cutoff)
        st.subheader(f"Événements Forecast éligibles : {len(eligible):,}")
        result = predict_with_bundle(eligible, cutoff)
        st.dataframe(result.head(100), use_container_width=True)
        st.download_button("Exporter Excel", excel_bytes(result), "opencell_predictions.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    except ValueError as exc:
        st.error(str(exc))


