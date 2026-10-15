"""Utilitaires de dates pour le projet."""
from __future__ import annotations
import pandas as pd
import numpy as np
from typing import Optional, Union
from datetime import datetime, date, timedelta


def add_business_days(start: pd.Timestamp, days: int) -> pd.Timestamp:
    """Ajoute des jours ouvrés (approximation simple: skip weekends)."""
    current = pd.Timestamp(start)
    added = 0
    while added < days:
        current += timedelta(days=1)
        if current.weekday() < 5:  # Mon-Fri
            added += 1
    return current


def days_between(d1: Union[pd.Timestamp, datetime, date], d2: Union[pd.Timestamp, datetime, date]) -> int:
    """Différence en jours entre deux dates."""
    return (pd.Timestamp(d2) - pd.Timestamp(d1)).days


def cutoff_aligned_dates(
    df: pd.DataFrame,
    date_col: str,
    cutoff: pd.Timestamp,
    include_cutoff: bool = True
) -> pd.Series:
    """Masque pour dates <= cutoff (ou < si include_cutoff=False)."""
    dates = pd.to_datetime(df[date_col], errors='coerce')
    if include_cutoff:
        return dates <= cutoff
    return dates < cutoff


def simulate_cutoff(
    df: pd.DataFrame,
    cutoff_date: pd.Timestamp,
    invoice_date_col: str = 'Invoice_Date',
    paid_date_col: str = 'Date_Paid',
    event_col: str = 'Event',
    duration_col: str = 'Duration'
) -> pd.DataFrame:
    """
    Simule une date de clôture: recalcule Event/Duration comme si on était à cutoff_date.
    Les paiements après cutoff deviennent censurés.
    """
    df = df.copy()
    invoice_dates = pd.to_datetime(df[invoice_date_col], errors='coerce')
    paid_dates = pd.to_datetime(df[paid_date_col], errors='coerce')

    # Événement observé si payé avant ou à la clôture
    paid_before_cutoff = paid_dates.notna() & (paid_dates <= cutoff_date)

    df[event_col] = paid_before_cutoff.astype(int)
    df[duration_col] = np.where(
        paid_before_cutoff,
        (paid_dates - invoice_dates).dt.days,
        (cutoff_date - invoice_dates).dt.days
    )
    # Durée négative = facture après cutoff -> exclure
    df[duration_col] = df[duration_col].clip(lower=0)
    return df


def get_data_cutoff(df: pd.DataFrame, cutoff_col: str = 'Data_Cutoff_Date') -> pd.Timestamp:
    """Récupère la date de cutoff unique du dataset."""
    cutoffs = pd.to_datetime(df[cutoff_col], errors='coerce').dropna().unique()
    if len(cutoffs) == 0:
        raise ValueError(f'Aucune date de cutoff trouvée dans {cutoff_col}')
    if len(cutoffs) > 1:
        # Prendre la plus récente
        cutoff = max(cutoffs)
    else:
        cutoff = cutoffs[0]
    return pd.Timestamp(cutoff)


def format_date_fr(ts: Union[pd.Timestamp, datetime, date, str]) -> str:
    """Format date JJ/MM/AAAA."""
    return pd.Timestamp(ts).strftime('%d/%m/%Y')


def parse_flexible_date(series: pd.Series) -> pd.Series:
    """Parse dates avec plusieurs formats possibles."""
    return pd.to_datetime(series, errors='coerce', dayfirst=True, yearfirst=False)