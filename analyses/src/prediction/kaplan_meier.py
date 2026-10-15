"""Analyse Kaplan-Meier avec export structuré."""
from __future__ import annotations
import numpy as np
import pandas as pd
import json
from typing import Dict, List, Optional, Tuple
from dataclasses import dataclass, asdict
from lifelines import KaplanMeierFitter
from lifelines.plotting import add_at_risk_counts
import matplotlib.pyplot as plt


@dataclass
class KMGroupResult:
    variable: str
    group: str
    n: int
    events: int
    censored: int
    median_survival: Optional[float]
    survival_at_horizons: Dict[int, float]


def fit_kaplan_meier(
    durations: np.ndarray,
    events: np.ndarray,
    alpha: float = 0.05,
    label: str = 'Overall'
) -> KaplanMeierFitter:
    """Ajuste un modèle Kaplan-Meier."""
    kmf = KaplanMeierFitter(label=label)
    kmf.fit(durations, events, alpha=alpha)
    return kmf


def survival_table(
    kmf: KaplanMeierFitter,
    horizons: List[int]
) -> pd.DataFrame:
    """
    Crée le tableau de survie aux horizons donnés avec IC95%.
    """
    rows = []
    for h in horizons:
        s = kmf.predict(h)
        # IC depuis confidence_interval_
        ci = kmf.confidence_interval_
        if ci is not None and h in ci.index:
            lower = ci.loc[h, f'{kmf._label}_lower_0.95']
            upper = ci.loc[h, f'{kmf._label}_upper_0.95']
        else:
            lower = np.nan
            upper = np.nan

        # At risk
        at_risk = kmf._at_risk_counts
        if at_risk is not None and h in at_risk.index:
            n_at_risk = at_risk.loc[h, 'at_risk']
        else:
            n_at_risk = np.nan

        rows.append({
            'Horizon': h,
            'Survival_Probability': float(s) if np.isfinite(s) else np.nan,
            'Payment_Probability': float(1 - s) if np.isfinite(s) else np.nan,
            'Lower_95': float(lower) if np.isfinite(lower) else np.nan,
            'Upper_95': float(upper) if np.isfinite(upper) else np.nan,
            'At_Risk': int(n_at_risk) if np.isfinite(n_at_risk) else np.nan,
        })
    return pd.DataFrame(rows)


def analyze_groups(
    df: pd.DataFrame,
    group_cols: List[str],
    duration_col: str = 'Duration',
    event_col: str = 'Event',
    min_obs: int = 30,
    min_events: int = 5,
    horizons: List[int] = None
) -> List[KMGroupResult]:
    """Analyse KM par groupes avec seuils minimums."""
    if horizons is None:
        horizons = [7, 15, 30, 45, 60, 90, 120, 180, 365]

    results = []
    for col in group_cols:
        if col not in df.columns:
            continue
        groups = df[col].fillna('__MISSING__').unique()
        for g in groups:
            sub = df[df[col].fillna('__MISSING__') == g]
            n = len(sub)
            events = int(sub[event_col].sum())
            censored = n - events

            if n < min_obs or events < min_events:
                continue

            kmf = fit_kaplan_meier(sub[duration_col].values, sub[event_col].values, label=str(g))
            median = kmf.median_survival_time_
            median_val = float(median) if np.isfinite(median) else None

            surv_dict = {}
            for h in horizons:
                s = kmf.predict(h)
                surv_dict[h] = float(s) if np.isfinite(s) else np.nan

            results.append(KMGroupResult(
                variable=col,
                group=str(g),
                n=n,
                events=events,
                censored=censored,
                median_survival=median_val,
                survival_at_horizons=surv_dict
            ))
    return results


def plot_kaplan_meier(
    kmf: KaplanMeierFitter,
    title: str = 'Kaplan-Meier — Temps jusqu\'au règlement',
    xlabel: str = 'Jours depuis la facture',
    ylabel: str = 'Probabilité de ne pas encore être payé',
    figsize: Tuple[int, int] = (10, 6),
    show_at_risk: bool = True
) -> plt.Figure:
    """Trace la courbe KM avec IC et at-risk."""
    fig, ax = plt.subplots(figsize=figsize)
    kmf.plot_survival_function(ax=ax, ci_show=True)
    if show_at_risk:
        add_at_risk_counts(kmf, ax=ax)
    ax.set_title(title)
    ax.set_xlabel(xlabel)
    ax.set_ylabel(ylabel)
    ax.set_ylim(0, 1.05)
    ax.grid(alpha=0.25)
    plt.tight_layout()
    return fig


def plot_kaplan_meier_by_group(
    df: pd.DataFrame,
    group_col: str,
    duration_col: str = 'Duration',
    event_col: str = 'Event',
    eligible_groups: List[str] = None,
    title: str = None,
    figsize: Tuple[int, int] = (10, 6)
) -> plt.Figure:
    """Trace les courbes KM pour plusieurs groupes."""
    fig, ax = plt.subplots(figsize=figsize)
    if eligible_groups is None:
        sizes = df[group_col].fillna('__MISSING__').value_counts()
        eligible_groups = sizes[sizes >= 30].index.tolist()

    for g in eligible_groups[:6]:  # Max 6 groupes pour lisibilité
        sub = df[df[group_col].fillna('__MISSING__') == g]
        if sub[event_col].sum() == 0:
            continue
        kmf = KaplanMeierFitter(label=str(g))
        kmf.fit(sub[duration_col], sub[event_col])
        kmf.plot_survival_function(ax=ax, ci_show=False)

    ax.set_title(title or f'Kaplan-Meier par {group_col}')
    ax.set_xlabel('Jours depuis la facture')
    ax.set_ylabel('Probabilité de ne pas être payé')
    ax.grid(alpha=0.25)
    plt.tight_layout()
    return fig


def km_summary_to_json(
    n_obs: int,
    n_events: int,
    n_censored: int,
    duration_stats: Dict,
    median_survival: Optional[float],
    survival_table_df: pd.DataFrame,
    groups: List[KMGroupResult],
    output_path: str
) -> Dict:
    """Crée le résumé JSON complet."""
    summary = {
        'observations': n_obs,
        'events': n_events,
        'censored': n_censored,
        'censored_rate': n_censored / n_obs if n_obs > 0 else 0,
        'duration_min': duration_stats.get('min'),
        'duration_median': duration_stats.get('median'),
        'duration_mean': duration_stats.get('mean'),
        'duration_max': duration_stats.get('max'),
        'median_survival_days': median_survival,
        'survival_points': survival_table_df.set_index('Horizon')['Survival_Probability'].to_dict(),
        'payment_probabilities': survival_table_df.set_index('Horizon')['Payment_Probability'].to_dict(),
        'confidence_intervals': {
            int(row['Horizon']): {'lower': row['Lower_95'], 'upper': row['Upper_95']}
            for _, row in survival_table_df.iterrows() if np.isfinite(row['Lower_95'])
        },
        'at_risk': survival_table_df.set_index('Horizon')['At_Risk'].to_dict(),
        'groups': [asdict(g) for g in groups],
    }
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(summary, f, indent=2, default=str, ensure_ascii=False)
    return summary