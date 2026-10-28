"""Adaptateur baseline historique en mode ombre, sans publication."""
from __future__ import annotations
from dataclasses import dataclass
import pandas as pd
@dataclass(frozen=True)
class BaselineConfig:
    minimum_client_payments: int = 3
def _column(frame, *names):
    lookup={str(c).strip().casefold():c for c in frame.columns}
    return next((lookup[n.casefold()] for n in names if n.casefold() in lookup),None)
def _norm(value): return value.astype("string").str.strip().str.casefold()
def _event_key(frame):
    for name in ("event_id","canonical_id","Key"):
        col=_column(frame,name)
        if col and frame[col].astype("string").str.strip().ne("").any(): return frame[col].astype("string")
    client,invoice,inv_id=(_column(frame,"End customer","Billable customer","Customer"),_column(frame,"Invoice date","Invoice_Date"),_column(frame,"Invoice ID","Invoice_ID"))
    if client and invoice and inv_id: return frame[client].astype("string")+"|"+pd.to_datetime(frame[invoice],errors="coerce").dt.strftime("%Y-%m-%d")+"|"+frame[inv_id].astype("string")
    return pd.Series(frame.index.astype(str),index=frame.index,dtype="string")
def predict_baseline_shadow(eligible, source, cutoff, *, config=BaselineConfig()):
    si,sp,ss,src,sc=_column(source,"Invoice date","Invoice_Date"),_column(source,"Date paid","Date_Paid"),_column(source,"Payment status","Payment_Status"),_column(source,"Source"),_column(source,"End customer","Billable customer","Customer")
    oi,oc=_column(eligible,"Invoice date","Invoice_Date"),_column(eligible,"End customer","Billable customer","Customer")
    if not all((si,sp,ss,sc,oi,oc)): raise ValueError("Colonnes nécessaires absentes pour la baseline historique")
    hist=source.copy(); hist["_invoice"]=pd.to_datetime(hist[si],errors="coerce"); hist["_paid"]=pd.to_datetime(hist[sp],errors="coerce"); hist["_delay"]=(hist["_paid"]-hist["_invoice"]).dt.days
    hist=hist.loc[hist["_invoice"].le(cutoff)&hist["_paid"].le(cutoff)&hist["_delay"].ge(0)&_norm(hist[ss]).eq("paid")]
    if src: hist=hist.loc[~_norm(hist[src]).eq("forecast")]
    grouped=hist.groupby(sc,dropna=False)["_delay"]; med,mean,count=grouped.median(),grouped.mean(),grouped.size(); global_med=float(hist["_delay"].median()) if not hist.empty else None
    out=eligible.copy(); out["event_id"]=_event_key(out); out["Predicted payment date"]=pd.NaT; out["Predicted payment delay days"]=pd.NA; out["Prediction method"]="UNAVAILABLE"; out["Prediction status"]="REVIEW"; out["Prediction reason"]="NO_HISTORICAL_PAYMENT_EVIDENCE"; out["Prediction cutoff date"]=cutoff.normalize(); out["Model version"]="baseline-shadow-v1"
    values={}
    for key,rows in out.groupby("event_id",dropna=False):
        client=rows.iloc[0][oc]; n=int(count.get(client,0)) if pd.notna(client) else 0
        values[str(key)]=(float(med[client]),"CLIENT_MEDIAN") if n>=config.minimum_client_payments else ((float(mean[client]),"CLIENT_MEAN_FALLBACK") if n>0 else ((global_med,"GLOBAL_MEDIAN_FALLBACK") if global_med is not None else None))
    for idx,key in out["event_id"].astype("string").items():
        selected=values.get(str(key)); date=pd.to_datetime(out.at[idx,oi],errors="coerce")
        if selected is None or pd.isna(date): continue
        delay,method=selected; out.at[idx,"Predicted payment delay days"]=delay; out.at[idx,"Predicted payment date"]=date+pd.Timedelta(days=round(delay)); out.at[idx,"Prediction method"]=method; out.at[idx,"Prediction status"]="ESTIMATED_SHADOW"; out.at[idx,"Prediction reason"]="HISTORICAL_BASELINE_EXPERIMENTAL"
    return out
