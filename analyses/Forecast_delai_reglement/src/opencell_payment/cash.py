"""Mesure T14 des encaissements sans additionner les scénarios."""
from __future__ import annotations
import pandas as pd


def monthly_cash(frame: pd.DataFrame, date_column: str, amount_column: str, *, scenario_column: str = "Scenario") -> pd.DataFrame:
    required = {date_column, amount_column}
    missing = required - set(frame.columns)
    if missing:
        raise ValueError(f"colonnes absentes: {sorted(missing)}")
    out = frame.copy(); out[date_column] = pd.to_datetime(out[date_column], errors="coerce"); out[amount_column] = pd.to_numeric(out[amount_column], errors="coerce")
    out = out.loc[out[date_column].notna() & out[amount_column].notna()].copy(); out["month"] = out[date_column].dt.to_period("M").astype("string")
    group = ["month"] + ([scenario_column] if scenario_column in out.columns else [])
    return out.groupby(group, dropna=False, as_index=False)[amount_column].sum().rename(columns={amount_column: "cash_amount"})


def cash_metrics(actual: pd.DataFrame, estimate: pd.DataFrame, *, amount_column: str = "cash_amount") -> dict[str, float]:
    merged = actual.merge(estimate, on=[c for c in actual.columns if c != amount_column], how="outer", suffixes=("_actual", "_estimate")).fillna(0)
    err = merged[f"{amount_column}_estimate"] - merged[f"{amount_column}_actual"]
    denom = merged[f"{amount_column}_actual"].abs().sum()
    return {"wape": float(err.abs().sum() / denom) if denom else float("nan"), "bias": float(err.sum()), "mae": float(err.abs().mean()) if len(err) else float("nan")}
