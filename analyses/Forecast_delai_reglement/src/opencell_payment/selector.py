"""Arbitre hybride entre baseline et modèles de survie (T11/T12)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Mapping

import pandas as pd


@dataclass(frozen=True)
class SelectionRules:
    min_history: int = 5
    max_relative_mae: float = 0.02
    min_validation_rows: int = 30
    preferred_methods: tuple[str, ...] = ("B3_CLIENT_MEDIAN", "KM_P50", "COX_P50", "RSF_P50")


def select_method(profile: Mapping[str, object], scores: pd.DataFrame, *, rules: SelectionRules = SelectionRules()) -> dict[str, object]:
    """Sélectionne une méthode avec repli explicite et sans lire le test final."""
    required = {"method", "mae_days", "n_evaluated", "split"}
    missing = required - set(scores.columns)
    if missing:
        raise ValueError(f"scores incomplets: {sorted(missing)}")
    candidates = scores.loc[scores["split"].astype("string").str.lower().ne("test")].copy()
    candidates["mae_days"] = pd.to_numeric(candidates["mae_days"], errors="coerce")
    candidates["n_evaluated"] = pd.to_numeric(candidates["n_evaluated"], errors="coerce")
    candidates = candidates.loc[candidates["mae_days"].notna() & candidates["n_evaluated"].ge(rules.min_validation_rows)]
    history = int(pd.to_numeric(profile.get("history_count", 0), errors="coerce") or 0)
    if candidates.empty:
        return {"prediction_method": "B1_GLOBAL_MEDIAN", "confidence_level": "LOW", "fallback_reason": "NO_VALIDATION_EVIDENCE"}
    best = candidates.sort_values(["mae_days", "method"]).iloc[0]
    method = str(best["method"])
    if method == "B3_CLIENT_MEDIAN" and history < rules.min_history:
        method = "B2_CATEGORY_MEDIAN"
        reason = "INSUFFICIENT_CLIENT_HISTORY"
    else:
        reason = "VALIDATION_BEST"
    confidence = "HIGH" if int(best["n_evaluated"]) >= 100 else "MEDIUM"
    return {"prediction_method": method, "confidence_level": confidence, "validation_sample_size": int(best["n_evaluated"]), "validation_mae_days": float(best["mae_days"]), "fallback_reason": reason}


def select_methods(profiles: pd.DataFrame, scores: pd.DataFrame, *, rules: SelectionRules = SelectionRules()) -> pd.DataFrame:
    """Applique l'arbitre par client; le score final reste hors test."""
    rows = []
    for _, profile in profiles.iterrows():
        client = profile.get("client_id")
        client_scores = scores.loc[scores.get("client_id", pd.Series(index=scores.index)).eq(client)] if "client_id" in scores else scores
        row = {"client_id": client, **select_method(profile, client_scores, rules=rules)}
        rows.append(row)
    return pd.DataFrame(rows)
