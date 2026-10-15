"""Prédiction individuelle avec intervalles d'incertitude."""
from __future__ import annotations
import numpy as np
import pandas as pd
from typing import Dict, List, Optional, Tuple, Any
from dataclasses import dataclass, asdict
from lifelines import CoxPHFitter
from src.prediction.preprocessing import PreprocessingConfig, apply_preprocessing
from src.utils.dates import format_date_fr, add_business_days


@dataclass
class IndividualPrediction:
    """Prédiction pour une facture individuelle."""
    Invoice_ID: str
    End_Customer: str
    Invoice_Date: str
    Base_Amount_Ex_VAT: float
    Payment_Terms_Days: Optional[float]
    Predicted_Delay: float
    Predicted_Payment_Date: str
    P25_Delay: float
    P50_Delay: float
    P75_Delay: float
    Prediction_Interval_Width: float
    Lower_Payment_Date: str
    Upper_Payment_Date: str
    Historical_Customer_Count: Optional[int]
    Model_Name: str
    Data_Cutoff_Date: str
    Customer_Historical_Mean_Delay: Optional[float] = None
    Customer_Historical_Median_Delay: Optional[float] = None
    Customer_Historical_Payment_Count: Optional[int] = None


def predict_survival_quantiles(
    model: CoxPHFitter,
    X: pd.DataFrame,
    quantiles: List[float] = [0.25, 0.5, 0.75]
) -> np.ndarray:
    """
    Prédit les quantiles de temps de survie (délais de paiement).
    Retourne array (n_samples, n_quantiles).
    """
    surv = model.predict_survival_function(X)
    n_samples = surv.shape[1]
    results = np.full((n_samples, len(quantiles)), np.nan)

    for i in range(n_samples):
        s = surv.iloc[:, i].values
        t = surv.index.values
        for q_idx, q in enumerate(quantiles):
            target = 1 - q
            below = np.where(s <= target)[0]
            if len(below) > 0:
                results[i, q_idx] = t[below[0]]
    return results


def compute_prediction_confidence(
    p25: np.ndarray,
    p50: np.ndarray,
    p75: np.ndarray,
    hist_count: np.ndarray
) -> List[str]:
    """
    Calcule un indicateur de confiance basé sur l'intervalle interquartile
    et l'historique client.
    """
    iqr = p75 - p25
    confidences = []
    for i in range(len(p50)):
        if not np.isfinite(p50[i]) or not np.isfinite(iqr[i]):
            confidences.append('Unknown')
            continue
        width = iqr[i]
        count = hist_count[i] if i < len(hist_count) and np.isfinite(hist_count[i]) else 0

        # Règles explicites documentées
        if count >= 10 and width <= 20:
            confidences.append('High')
        elif count >= 3 and width <= 40:
            confidences.append('Medium')
        elif count >= 1:
            confidences.append('Low')
        else:
            confidences.append('Very Low (no history)')
    return confidences


def create_individual_predictions(
    test_df: pd.DataFrame,
    model: CoxPHFitter,
    config: PreprocessingConfig,
    feature_cols: List[str],
    data_cutoff: pd.Timestamp,
    model_name: str = 'CoxPH',
    quantiles: List[float] = [0.25, 0.5, 0.75]
) -> pd.DataFrame:
    """
    Crée des prédictions individuelles formatées pour export.
    """
    # Préparer features
    X = apply_preprocessing(test_df, config, feature_cols)

    # Prédire quantiles
    quantile_preds = predict_survival_quantiles(model, X, quantiles)
    p25 = quantile_preds[:, 0]
    p50 = quantile_preds[:, 1]
    p75 = quantile_preds[:, 2]

    # Fallback: si médiane non identifiable, utiliser moyenne ou fallback
    fallback_delay = float(test_df.get('Customer_Historical_Median_Delay', pd.Series([30]*len(test_df))).fillna(30).median())
    p50_filled = np.where(np.isfinite(p50), p50, fallback_delay)
    p25_filled = np.where(np.isfinite(p25), p25, p50_filled * 0.7)
    p75_filled = np.where(np.isfinite(p75), p75, p50_filled * 1.5)

    # Calculer intervalles
    interval_width = p75_filled - p25_filled

    # Dates de paiement prédites
    invoice_dates = pd.to_datetime(test_df['Invoice_Date'], errors='coerce')
    pred_dates = invoice_dates + pd.to_timedelta(p50_filled, unit='D')
    lower_dates = invoice_dates + pd.to_timedelta(p25_filled, unit='D')
    upper_dates = invoice_dates + pd.to_timedelta(p75_filled, unit='D')

    # Historique client
    hist_count = test_df.get('Customer_Historical_Payment_Count', pd.Series([np.nan]*len(test_df))).values
    hist_mean = test_df.get('Customer_Historical_Mean_Delay', pd.Series([np.nan]*len(test_df))).values
    hist_median = test_df.get('Customer_Historical_Median_Delay', pd.Series([np.nan]*len(test_df))).values

    # Confiance
    confidence = compute_prediction_confidence(p25_filled, p50_filled, p75_filled, hist_count)

    # Construire DataFrame résultat
    results = []
    for i in range(len(test_df)):
        row = test_df.iloc[i]
        pred = IndividualPrediction(
            Invoice_ID=str(row.get('Invoice_ID', f'ROW_{i}')),
            End_Customer=str(row.get('End_Customer', 'UNKNOWN')),
            Invoice_Date=format_date_fr(row['Invoice_Date']) if pd.notna(row.get('Invoice_Date')) else 'N/A',
            Base_Amount_Ex_VAT=float(row.get('Base_Amount_Ex_VAT', 0)),
            Payment_Terms_Days=float(row['Payment_Terms_Days']) if pd.notna(row.get('Payment_Terms_Days')) else None,
            Predicted_Delay=float(p50_filled[i]),
            Predicted_Payment_Date=format_date_fr(pred_dates[i]) if pd.notna(pred_dates[i]) else 'N/A',
            P25_Delay=float(p25_filled[i]),
            P50_Delay=float(p50_filled[i]),
            P75_Delay=float(p75_filled[i]),
            Prediction_Interval_Width=float(interval_width[i]),
            Lower_Payment_Date=format_date_fr(lower_dates[i]) if pd.notna(lower_dates[i]) else 'N/A',
            Upper_Payment_Date=format_date_fr(upper_dates[i]) if pd.notna(upper_dates[i]) else 'N/A',
            Historical_Customer_Count=int(hist_count[i]) if np.isfinite(hist_count[i]) else None,
            Customer_Historical_Mean_Delay=float(hist_mean[i]) if np.isfinite(hist_mean[i]) else None,
            Customer_Historical_Median_Delay=float(hist_median[i]) if np.isfinite(hist_median[i]) else None,
            Customer_Historical_Payment_Count=int(hist_count[i]) if np.isfinite(hist_count[i]) else None,
            Model_Name=model_name,
            Data_Cutoff_Date=format_date_fr(data_cutoff),
        )
        results.append(asdict(pred))

    return pd.DataFrame(results)


def export_predictions_excel(
    predictions_df: pd.DataFrame,
    output_path: str,
    metadata: Optional[Dict] = None
) -> None:
    """Exporte les prédictions vers Excel avec onglet métadonnées."""
    with pd.ExcelWriter(output_path, engine='openpyxl') as writer:
        predictions_df.to_excel(writer, sheet_name='Predictions', index=False)
        if metadata:
            meta_df = pd.DataFrame([metadata])
            meta_df.to_excel(writer, sheet_name='Metadata', index=False)