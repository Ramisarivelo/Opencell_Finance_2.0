"""Métriques de performance partagées pour survival analysis."""
from __future__ import annotations
import numpy as np
import pandas as pd
from typing import Dict, List, Optional, Tuple
from lifelines.utils import concordance_index
from scipy import stats


def point_metrics(y_true: np.ndarray, y_pred: np.ndarray) -> Dict[str, float]:
    """Métriques d'erreur ponctuelle sur les délais observés."""
    y_true = np.asarray(y_true, dtype=float)
    y_pred = np.asarray(y_pred, dtype=float)
    mask = np.isfinite(y_true) & np.isfinite(y_pred)
    if not mask.any():
        return {k: np.nan for k in ['MAE', 'MedAE', 'RMSE', 'Bias', 'pct_7d', 'pct_15d', 'pct_30d', 'N']}
    y_true = y_true[mask]
    y_pred = y_pred[mask]
    err = y_pred - y_true
    abs_err = np.abs(err)
    return {
        'MAE': float(abs_err.mean()),
        'MedAE': float(np.median(abs_err)),
        'RMSE': float(np.sqrt((err ** 2).mean())),
        'Bias': float(err.mean()),
        'pct_7d': float((abs_err <= 7).mean()),
        'pct_15d': float((abs_err <= 15).mean()),
        'pct_30d': float((abs_err <= 30).mean()),
        'N': int(len(y_true)),
    }


def c_index(durations: np.ndarray, events: np.ndarray, predictions: np.ndarray) -> float:
    """C-index de concordance (plus bas = meilleur pour predict_median)."""
    mask = np.isfinite(durations) & np.isfinite(events) & np.isfinite(predictions)
    if not mask.any() or events[mask].sum() == 0:
        return np.nan
    return float(concordance_index(durations[mask], -predictions[mask], events[mask]))


def brier_score_survival(
    kmf_survival: np.ndarray,
    durations: np.ndarray,
    events: np.ndarray,
    time_points: np.ndarray
) -> np.ndarray:
    """
    Brier score pour la survie à plusieurs horizons.
    kmf_survival: (n_samples, n_time_points) probabilités de survie prédites S(t)
    """
    from sklearn.metrics import brier_score_loss
    n_samples = len(durations)
    scores = []
    for i, t in enumerate(time_points):
        # Observed: 1 si événement avant t, 0 si censuré après t ou événement après t
        y_true = ((durations <= t) & (events == 1)).astype(float)
        # Pour les censurés avant t, on ne peut pas savoir -> poids IPCW serait idéal
        # Version simple: exclure censurés avant t
        censored_before = (durations < t) & (events == 0)
        valid = ~censored_before
        if valid.sum() == 0:
            scores.append(np.nan)
            continue
        y_pred = kmf_survival[valid, i]
        y_true_valid = y_true[valid]
        try:
            scores.append(brier_score_loss(y_true_valid, 1 - y_pred))
        except ValueError:
            scores.append(np.nan)
    return np.array(scores)


def integrated_brier_score(brier_scores: np.ndarray, time_points: np.ndarray) -> float:
    """Intégration trapézoïdale du Brier score sur le temps."""
    valid = np.isfinite(brier_scores)
    if valid.sum() < 2:
        return np.nan
    return float(np.trapz(brier_scores[valid], time_points[valid]))


def bootstrap_ci(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    metric_func,
    n_bootstrap: int = 500,
    confidence: float = 0.95,
    random_state: int = 42
) -> Tuple[float, float]:
    """Intervalle de confiance bootstrap pour une métrique."""
    rng = np.random.default_rng(random_state)
    y_true = np.asarray(y_true)
    y_pred = np.asarray(y_pred)
    mask = np.isfinite(y_true) & np.isfinite(y_pred)
    y_true = y_true[mask]
    y_pred = y_pred[mask]
    n = len(y_true)
    if n == 0:
        return (np.nan, np.nan)
    values = []
    for _ in range(n_bootstrap):
        idx = rng.integers(0, n, n)
        values.append(metric_func(y_true[idx], y_pred[idx]))
    values = np.array(values)
    values = values[np.isfinite(values)]
    if len(values) == 0:
        return (np.nan, np.nan)
    alpha = (1 - confidence) / 2
    return (float(np.percentile(values, 100 * alpha)), float(np.percentile(values, 100 * (1 - alpha))))


def calibration_curve(
    predicted_probs: np.ndarray,
    observed_events: np.ndarray,
    n_bins: int = 10
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Courbe de calibration pour probabilités de survie.
    Retourne (bin_centers, observed_freq, predicted_mean) par bin.
    """
    predicted_probs = np.asarray(predicted_probs)
    observed_events = np.asarray(observed_events)
    mask = np.isfinite(predicted_probs) & np.isfinite(observed_events)
    predicted_probs = predicted_probs[mask]
    observed_events = observed_events[mask]
    if len(predicted_probs) == 0:
        return (np.array([]), np.array([]), np.array([]))
    bins = np.linspace(0, 1, n_bins + 1)
    bin_centers = (bins[:-1] + bins[1:]) / 2
    observed_freq = np.zeros(n_bins)
    predicted_mean = np.zeros(n_bins)
    counts = np.zeros(n_bins)
    for i in range(n_bins):
        in_bin = (predicted_probs >= bins[i]) & (predicted_probs < bins[i + 1])
        if i == n_bins - 1:
            in_bin = in_bin | (predicted_probs == 1.0)
        if in_bin.any():
            observed_freq[i] = observed_events[in_bin].mean()
            predicted_mean[i] = predicted_probs[in_bin].mean()
            counts[i] = in_bin.sum()
    valid = counts > 0
    return bin_centers[valid], observed_freq[valid], predicted_mean[valid]


def prediction_interval_coverage(
    lower: np.ndarray,
    upper: np.ndarray,
    actual: np.ndarray
) -> float:
    """Proportion d'observations dans l'intervalle [lower, upper]."""
    lower = np.asarray(lower)
    upper = np.asarray(upper)
    actual = np.asarray(actual)
    mask = np.isfinite(lower) & np.isfinite(upper) & np.isfinite(actual)
    if not mask.any():
        return np.nan
    return float(((actual[mask] >= lower[mask]) & (actual[mask] <= upper[mask])).mean())


def interval_width_stats(lower: np.ndarray, upper: np.ndarray) -> Dict[str, float]:
    """Statistiques sur la largeur des intervalles de prédiction."""
    lower = np.asarray(lower)
    upper = np.asarray(upper)
    mask = np.isfinite(lower) & np.isfinite(upper) & (upper >= lower)
    if not mask.any():
        return {'mean_width': np.nan, 'median_width': np.nan, 'p25_width': np.nan, 'p75_width': np.nan}
    widths = upper[mask] - lower[mask]
    return {
        'mean_width': float(widths.mean()),
        'median_width': float(np.median(widths)),
        'p25_width': float(np.percentile(widths, 25)),
        'p75_width': float(np.percentile(widths, 75)),
    }