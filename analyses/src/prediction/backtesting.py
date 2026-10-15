"""Backtesting temporel (walk-forward) pour modèles de survie."""
from __future__ import annotations
import numpy as np
import pandas as pd
from typing import Dict, List, Callable, Optional, Any, Tuple
from dataclasses import dataclass, field
from lifelines import CoxPHFitter
import warnings


@dataclass
class FoldResult:
    """Résultats d'un fold de backtesting."""
    fold_idx: int
    train_start: pd.Timestamp
    train_end: pd.Timestamp
    test_start: pd.Timestamp
    test_end: pd.Timestamp
    n_train: int
    n_test: int
    n_events_train: int
    n_events_test: int
    metrics: Dict[str, float] = field(default_factory=dict)
    baseline_metrics: Dict[str, float] = field(default_factory=dict)
    cox_metrics: Dict[str, float] = field(default_factory=dict)
    model: Any = None
    predictions: Optional[pd.DataFrame] = None
    baseline_predictions: Optional[np.ndarray] = None
    cox_predictions: Optional[np.ndarray] = None


@dataclass
class BacktestConfig:
    """Configuration du backtesting temporel."""
    n_folds: int = 4
    min_train_size: int = 100
    gap_days: int = 0  # Gap entre train et test pour éviter fuite
    time_column: str = 'Invoice_Date'
    duration_column: str = 'Duration'
    event_column: str = 'Event'
    customer_column: str = 'End_Customer'


def temporal_folds(
    df: pd.DataFrame,
    config: BacktestConfig
) -> List[Tuple[pd.DataFrame, pd.DataFrame]]:
    """
    Génère des folds temporels contigus (walk-forward).
    Retourne liste de (train_df, test_df).
    """
    df = df.sort_values(config.time_column).reset_index(drop=True)
    n = len(df)
    fold_size = n // (config.n_folds + 1)
    if fold_size < config.min_train_size:
        raise ValueError(f'Fold size {fold_size} < min_train_size {config.min_train_size}')

    folds = []
    for i in range(config.n_folds):
        train_end_idx = (i + 1) * fold_size
        test_start_idx = train_end_idx + config.gap_days
        test_end_idx = min((i + 2) * fold_size, n)

        train = df.iloc[:train_end_idx].copy()
        test = df.iloc[test_start_idx:test_end_idx].copy()

        if len(train) >= config.min_train_size and len(test) > 0:
            folds.append((train, test))
    return folds


def compute_customer_history(
    train_df: pd.DataFrame,
    test_df: pd.DataFrame,
    customer_col: str = 'End_Customer',
    date_col: str = 'Invoice_Date',
    delay_col: str = 'Payment_Delay',
    event_col: str = 'Event'
) -> pd.DataFrame:
    """
    Calcule l'historique client pour le test UNIQUEMENT à partir du train.
    Ne JAMAIS utiliser les données de test dans l'historique.
    """
    # Historique uniquement sur train (événements observés)
    train_paid = train_df[train_df[event_col] == 1].copy()

    if len(train_paid) == 0:
        # Pas d'historique dispo
        test_df = test_df.copy()
        for col in ['Customer_Historical_Payment_Count', 'Customer_Historical_Mean_Delay',
                    'Customer_Historical_Median_Delay', 'Customer_Historical_OnTime_Rate',
                    'Customer_Historical_P90_Delay', 'Customer_Historical_Payment_Rate']:
            test_df[col] = np.nan
        return test_df

    # Agrégations par client sur train
    hist = train_paid.groupby(customer_col)[delay_col].agg([
        ('Customer_Historical_Payment_Count', 'count'),
        ('Customer_Historical_Mean_Delay', 'mean'),
        ('Customer_Historical_Median_Delay', 'median'),
        ('Customer_Historical_P90_Delay', lambda x: x.quantile(0.9)),
    ]).reset_index()

    # On-time rate (délai <= termes de paiement si dispo, sinon <= 30 jours)
    if 'Payment_Terms_Days' in train_paid.columns:
        ontime = train_paid.groupby(customer_col).apply(
            lambda g: (g[delay_col] <= g['Payment_Terms_Days']).mean()
        ).rename('Customer_Historical_OnTime_Rate')
    else:
        ontime = train_paid.groupby(customer_col).apply(
            lambda g: (g[delay_col] <= 30).mean()
        ).rename('Customer_Historical_OnTime_Rate')

    payment_rate = train_paid.groupby(customer_col)[event_col].mean().rename('Customer_Historical_Payment_Rate')

    hist = hist.merge(ontime, on=customer_col, how='left')
    hist = hist.merge(payment_rate, on=customer_col, how='left')

    # Merge sur test
    test_df = test_df.merge(hist, on=customer_col, how='left')
    return test_df


def baseline_global_median(train_df: pd.DataFrame, delay_col: str = 'Payment_Delay') -> float:
    """Baseline: médiane globale des délais payés dans train."""
    paid = train_df[train_df['Event'] == 1][delay_col]
    return float(paid.median()) if len(paid) else 0.0


def baseline_client_mean(
    train_df: pd.DataFrame,
    test_df: pd.DataFrame,
    customer_col: str = 'End_Customer',
    delay_col: str = 'Payment_Delay',
    global_fallback: Optional[float] = None
) -> np.ndarray:
    """Baseline: moyenne historique client (calculée sur train seulement)."""
    if global_fallback is None:
        global_fallback = baseline_global_median(train_df, delay_col)

    train_paid = train_df[train_df['Event'] == 1]
    client_means = train_paid.groupby(customer_col)[delay_col].mean()

    preds = test_df[customer_col].map(client_means).fillna(global_fallback).values
    return preds.astype(float)


def baseline_client_median(
    train_df: pd.DataFrame,
    test_df: pd.DataFrame,
    customer_col: str = 'End_Customer',
    delay_col: str = 'Payment_Delay',
    global_fallback: Optional[float] = None
) -> np.ndarray:
    """Baseline: médiane historique client (calculée sur train seulement)."""
    if global_fallback is None:
        global_fallback = baseline_global_median(train_df, delay_col)

    train_paid = train_df[train_df['Event'] == 1]
    client_medians = train_paid.groupby(customer_col)[delay_col].median()

    preds = test_df[customer_col].map(client_medians).fillna(global_fallback).values
    return preds.astype(float)


def fit_cox_model(
    train_df: pd.DataFrame,
    feature_cols: List[str],
    duration_col: str = 'Duration',
    event_col: str = 'Event',
    penalizer: float = 0.1,
    check_assumptions: bool = True
) -> Tuple[Optional[CoxPHFitter], Dict]:
    """Entraîne un modèle Cox avec vérifications."""
    metrics = {}
    # Préparer données
    train_data = train_df[feature_cols + [duration_col, event_col]].copy()
    train_data[duration_col] = pd.to_numeric(train_data[duration_col], errors='coerce')
    train_data[event_col] = pd.to_numeric(train_data[event_col], errors='coerce')
    train_data = train_data.dropna(subset=[duration_col, event_col])
    train_data = train_data[train_data[duration_col] >= 0]
    train_data[event_col] = train_data[event_col].astype(int)

    if train_data[duration_col].nunique() < 2:
        metrics['error'] = 'Duration degenerate: not enough unique values'
        return None, metrics

    metrics['n_train'] = len(train_data)
    metrics['n_events_train'] = int(train_data[event_col].sum())
    metrics['n_features'] = len(feature_cols)

    try:
        with warnings.catch_warnings():
            warnings.filterwarnings('ignore')
            model = CoxPHFitter(penalizer=penalizer)
            model.fit(train_data, duration_col=duration_col, event_col=event_col)

        metrics['converged'] = True
        metrics['log_likelihood'] = float(model.log_likelihood_)
        metrics['AIC'] = float(model.AIC_)
        metrics['concordance_index'] = float(model.concordance_index_)

        if check_assumptions:
            try:
                with warnings.catch_warnings():
                    warnings.filterwarnings('ignore')
                    model.check_assumptions(train_data, p_value_threshold=0.05, show_plots=False)
                metrics['ph_assumption'] = 'passed'
            except Exception as e:
                metrics['ph_assumption'] = f'failed: {str(e)[:200]}'

        return model, metrics

    except Exception as e:
        metrics['error'] = str(e)[:500]
        metrics['converged'] = False
        return None, metrics


def predict_cox_quantiles(
    model: CoxPHFitter,
    X: pd.DataFrame,
    quantiles: List[float] = [0.25, 0.5, 0.75]
) -> np.ndarray:
    """
    Prédit les quantiles de survie (délais) pour chaque observation.
    Retourne array (n_samples, n_quantiles) avec NaN si quantile non atteignable.
    """
    surv = model.predict_survival_function(X)
    # surv index = temps, columns = samples
    n_samples = surv.shape[1]
    results = np.full((n_samples, len(quantiles)), np.nan)

    for i in range(n_samples):
        s = surv.iloc[:, i].values
        t = surv.index.values
        for q_idx, q in enumerate(quantiles):
            # Trouver le premier temps où S(t) <= 1-q (i.e. probabilité paiement >= q)
            # S(t) = P(T > t), donc P(T <= t) = 1 - S(t)
            # On veut t tel que P(T <= t) >= q => S(t) <= 1-q
            target = 1 - q
            below = np.where(s <= target)[0]
            if len(below) > 0:
                results[i, q_idx] = t[below[0]]
    return results