"""Preprocessing reproductible pour survival models (fit sur train uniquement)."""
from __future__ import annotations
import numpy as np
import pandas as pd
from typing import Dict, List, Optional, Any, Tuple
from dataclasses import dataclass, field
import json


@dataclass
class PreprocessingConfig:
    """Configuration du preprocessing appris sur train."""
    numeric_columns: List[str] = field(default_factory=list)
    categorical_columns: List[str] = field(default_factory=list)
    numeric_fill: Dict[str, float] = field(default_factory=dict)
    categories: Dict[str, List[str]] = field(default_factory=dict)
    encoded_columns: List[str] = field(default_factory=list)
    target_columns: List[str] = field(default_factory=lambda: ['Duration', 'Event'])

    def to_dict(self) -> Dict:
        return {
            'numeric_columns': self.numeric_columns,
            'categorical_columns': self.categorical_columns,
            'numeric_fill': self.numeric_fill,
            'categories': self.categories,
            'encoded_columns': self.encoded_columns,
            'target_columns': self.target_columns,
        }

    @classmethod
    def from_dict(cls, d: Dict) -> 'PreprocessingConfig':
        return cls(**d)

    def save(self, path: str) -> None:
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(self.to_dict(), f, indent=2, ensure_ascii=False)

    @classmethod
    def load(cls, path: str) -> 'PreprocessingConfig':
        with open(path, 'r', encoding='utf-8') as f:
            return cls.from_dict(json.load(f))


def learn_preprocessing(
    train_df: pd.DataFrame,
    feature_cols: List[str],
    target_cols: List[str] = None
) -> PreprocessingConfig:
    """Apprend le preprocessing UNIQUEMENT sur les données d'entraînement."""
    if target_cols is None:
        target_cols = ['Duration', 'Event']

    config = PreprocessingConfig()
    config.target_columns = target_cols

    # Séparer numériques et catégorielles
    for c in feature_cols:
        if c not in train_df.columns:
            continue
        if pd.api.types.is_numeric_dtype(train_df[c]):
            config.numeric_columns.append(c)
            # Médiane pour imputation
            median_val = pd.to_numeric(train_df[c], errors='coerce').median()
            config.numeric_fill[c] = float(median_val) if np.isfinite(median_val) else 0.0
        else:
            config.categorical_columns.append(c)
            # Catégories observées dans train
            cats = sorted(train_df[c].astype('string').fillna('__MISSING__').unique().tolist())
            config.categories[c] = cats

    # Construire les noms de colonnes encodées (pour alignement train/test)
    encoded = []
    for c in config.numeric_columns:
        encoded.append(c)
    for c in config.categorical_columns:
        for v in config.categories[c]:
            encoded.append(f'{c}_{v}')
    config.encoded_columns = encoded

    return config


def apply_preprocessing(
    df: pd.DataFrame,
    config: PreprocessingConfig,
    feature_cols: List[str]
) -> pd.DataFrame:
    """Applique le preprocessing appris (alignement garanti)."""
    out = pd.DataFrame(index=df.index)

    # Numériques: imputation avec valeurs apprises
    for c in config.numeric_columns:
        if c in df.columns:
            vals = pd.to_numeric(df[c], errors='coerce')
            out[c] = vals.fillna(config.numeric_fill.get(c, 0.0)).astype(float)
        else:
            out[c] = config.numeric_fill.get(c, 0.0)

    # Catégorielles: one-hot avec catégories apprises
    for c in config.categorical_columns:
        if c in df.columns:
            dummies = pd.get_dummies(
                df[c].astype('string').fillna('__MISSING__'),
                prefix=c,
                dtype=float
            )
        else:
            dummies = pd.DataFrame(index=df.index)

        for v in config.categories.get(c, []):
            col_name = f'{c}_{v}'
            out[col_name] = dummies[col_name] if col_name in dummies.columns else 0.0

    # Aligner sur les colonnes encodées attendues
    out = out.reindex(columns=config.encoded_columns, fill_value=0.0)

    # Nettoyer inf/nan
    out = out.replace([np.inf, -np.inf], np.nan).fillna(0.0)

    return out


def prepare_survival_data(
    df: pd.DataFrame,
    feature_cols: List[str],
    config: PreprocessingConfig,
    duration_col: str = 'Duration',
    event_col: str = 'Event'
) -> Tuple[pd.DataFrame, pd.Series, pd.Series]:
    """Prépare X, y pour survival model."""
    X = apply_preprocessing(df, config, feature_cols)
    y_duration = pd.to_numeric(df[duration_col], errors='coerce')
    y_event = pd.to_numeric(df[event_col], errors='coerce').astype('Int64')

    # Filtrer valides
    mask = y_duration.notna() & y_event.isin([0, 1]) & (y_duration >= 0)
    X = X.loc[mask].reset_index(drop=True)
    y_duration = y_duration.loc[mask].reset_index(drop=True).astype(float)
    y_event = y_event.loc[mask].reset_index(drop=True).astype(int)

    return X, y_duration, y_event