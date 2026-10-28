"""Préparation d'un instantané Fact_Revenue Power BI pour la prédiction.

Le Parquet Power BI est une source brute (colonnes métier avec espaces). Cette
fonction produit le contrat canonique attendu par ``final_pipeline``. Elle ne
remplace pas l'audit complet du notebook 02 : elle applique les mêmes principes
(Invoice, déduplication des lignes, clôture explicite) et conserve la source.
"""
from __future__ import annotations
import re
from pathlib import Path
import numpy as np
import pandas as pd

ALIASES = {
    "Invoice_ID": "Invoice ID", "Invoice_Line_ID": "Invoice Line ID",
    "End_Customer": "End customer", "Billable_Customer": "Billable customer",
    "Invoice_Date": "Invoice date",
    "Date_Paid": "Date paid", "Due_Date": "Due date",
    "Payment_Terms": "Payment terms", "Base_Amount_Ex_VAT": "Base Amount Ex VAT",
    "Currency": "Currency", "Project": "Project",
    "Revenue_Category": "Revenue category", "Revenue_Subcategory": "Revenue sub-category",
    "Payment_Status": "Payment status", "Source": "Source", "Scenario": "Scenario",
    "TransType": "TransType", "Sales_Status": "Sales status", "Deal_Status": "Deal status",
}
REQUIRED = ["Invoice_ID", "End_Customer", "Invoice_Date", "Date_Paid", "Amount",
            "Payment_Terms", "Revenue_Category", "Revenue_Subcategory", "Currency", "Project"]
# Colonnes canoniques dont l'absence dans l'extrait n'est pas bloquante : elles
# deviennent alors manquantes (jamais une valeur inventee).
OPTIONAL_ALIASES = {"Billable_Customer"}


def _days(value):
    if value is None or pd.isna(value): return np.nan
    m = re.search(r"(\d+)\s*(?:day|days|j|jours)", str(value).lower())
    return float(m.group(1)) if m else np.nan


def prepare_powerbi_history(raw_path: str | Path, cutoff: str | pd.Timestamp | None = None) -> pd.DataFrame:
    raw = pd.read_parquet(raw_path)
    missing = [v for k, v in ALIASES.items()
               if v not in raw.columns and k not in OPTIONAL_ALIASES]
    if missing: raise ValueError("Fact_Revenue Power BI incomplet : " + ", ".join(missing))
    f = raw.rename(columns={v:k for k,v in ALIASES.items()}).copy()
    for key in OPTIONAL_ALIASES:
        if key not in f.columns:
            f[key] = pd.NA
    for c in ["Invoice_Date", "Date_Paid", "Due_Date"]:
        f[c] = pd.to_datetime(f[c], errors="coerce").dt.normalize()
    f = f[f.Invoice_ID.notna()].copy()
    if "Scenario" in f:
        scenarios = f.Scenario.dropna().astype(str).unique()
        if "Base case" in scenarios: f = f[f.Scenario.eq("Base case")]
    if "TransType" in f: f = f[f.TransType.eq("Invoice")]
    f["_amount"] = pd.to_numeric(f["Base_Amount_Ex_VAT"], errors="coerce")
    # Une ligne répétée par période ne doit être comptée qu'une fois.
    line = f.dropna(subset=["_amount"]).drop_duplicates(["Invoice_ID", "Invoice_Line_ID", "_amount"])
    amount = line.groupby("Invoice_ID")['_amount'].sum().rename("Amount")
    first_cols = [c for c in f.columns if c not in {"Invoice_ID", "_amount", "Base_Amount_Ex_VAT"}]
    out = f.sort_values(["Invoice_ID", "Invoice_Date"]).groupby("Invoice_ID", as_index=False)[first_cols].first()
    out = out.merge(amount, left_on="Invoice_ID", right_index=True, how="inner")
    if cutoff is None:
        observed = pd.concat([out["Invoice_Date"], out["Date_Paid"]], ignore_index=True).dropna()
        cutoff = observed.max().normalize()
    cutoff = pd.Timestamp(cutoff).normalize()
    paid = out.Date_Paid.notna() & out.Date_Paid.le(cutoff)
    out["Event"] = paid.astype("int8")
    delay = (out.Date_Paid - out.Invoice_Date).dt.days
    censored = (cutoff - out.Invoice_Date).dt.days
    out["Payment_Delay"] = delay.where(paid)
    out["Duration"] = delay.where(paid, censored).astype(float)
    out["Data_Cutoff_Date"] = cutoff
    out["Snapshot_Date"] = cutoff
    out["Payment_Terms_Days"] = out.Payment_Terms.map(_days)
    out["Survival_Eligible"] = out.Invoice_Date.notna() & out.Duration.ge(0) & out.End_Customer.notna()
    out["Invoice_Month"] = out.Invoice_Date.dt.month
    out["Invoice_Quarter"] = out.Invoice_Date.dt.quarter
    out["Invoice_Year"] = out.Invoice_Date.dt.year
    out["Amount_log"] = np.log1p(out.Amount.clip(lower=0))
    out["Days_To_Due"] = (out.Due_Date - out.Invoice_Date).dt.days
    return out[out.Survival_Eligible].reset_index(drop=True)


def latest_powerbi_history(analyses_root: str | Path) -> pd.DataFrame:
    root = Path(analyses_root)
    raw = root / "data" / "raw" / "powerbi" / "Fact_Revenue.parquet"
    if not raw.exists(): raise FileNotFoundError(f"Instantané Power BI absent : {raw}")
    return prepare_powerbi_history(raw)
