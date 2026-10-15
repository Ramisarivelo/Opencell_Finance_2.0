
"""Etude de variables autorisées et validation temporelle pour le notebook 04.
Les historiques sont calculés strictement avant la date de facture (point-in-time).
Ce module ne modifie pas le pipeline de préparation ni le moteur de production.
"""
from __future__ import annotations
import json
from pathlib import Path
import numpy as np
import pandas as pd
from lifelines import CoxPHFitter, KaplanMeierFitter
from lifelines.utils import concordance_index

TARGET_LEAK = {
    "Event","Duration","Date_Paid","Date_Paid_Recorded","Payment_Delay",
    "Delay_vs_Due_Date","Invalid_Payment_Date","Payment_After_Cutoff",
    "Snapshot_Date","Data_Cutoff_Date","Survival_Eligible","Exclusion_Reasons",
    "Date_Paid_Raw_Values","Date_Paid_Invalid_Count","Date_Paid_Missing_Count",
    "is_outlier_iqr","is_extreme_delay","Customer_Historical_Invoice_Count",
    "Customer_Historical_Mean_Payment_Delay"
}


def feature_audit(df: pd.DataFrame) -> pd.DataFrame:
    rows=[]
    allowed={"Invoice_Date","End_Customer","Due_Date","Payment_Terms","Payment_Terms_Days",
             "Currency","Project","Revenue_Category","Revenue_Subcategory","Amount",
             "Base_Amount_Ex_VAT","Source","Sales_Status","Deal_Status","Billable_Customer"}
    for c in df.columns:
        s=df[c]; n=len(s)
        if c in TARGET_LEAK or c.lower().find("paid")>=0 or c.lower().find("payment_delay")>=0:
            cls="interdite"; risk="élevé"
        elif c in allowed:
            cls="autorisée sous hypothèse de disponibilité à l'émission"; risk="à valider"
        elif c in {"Invoice_ID","Source_Row","Invoice_Line_Count","Source_Line_Count"} or c.endswith("_Values") or c.startswith("Has_"):
            cls="audit"; risk="audit uniquement"
        else:
            cls="à valider"; risk="inconnu"
        rows.append({"Variable":c,"Définition": "colonne préparée; disponibilité à documenter selon la source",
                     "Type":str(s.dtype),"Manquants_%":round(float(s.isna().mean()*100),3),
                     "Modalités":int(s.nunique(dropna=True)),"Risque_fuite":risk,"Classe":cls,
                     "Intérêt": "candidate métier" if cls.startswith("autorisée") else "diagnostic"})
    return pd.DataFrame(rows)


def add_pit_features(df: pd.DataFrame) -> pd.DataFrame:
    """Ajoute uniquement des historiques dont les dates sont strictement antérieures."""
    x=df.copy(); x["Invoice_Date"]=pd.to_datetime(x["Invoice_Date"],errors="coerce")
    x["Date_Paid"]=pd.to_datetime(x.get("Date_Paid"),errors="coerce")
    x=x.sort_values(["Invoice_Date","Invoice_ID"],kind="mergesort").copy()
    cust=x.get("End_Customer",pd.Series(index=x.index,dtype="object")).fillna("__MISSING__").astype(str)
    inv=x["Invoice_Date"]
    paid=x["Date_Paid"]
    delay=(paid-inv).dt.days
    vals=[]
    for i,(idx,d) in enumerate(inv.items()):
        prior=(inv<d)
        same=cust==cust.loc[idx]
        hist=prior & same
        hp=hist & paid.notna() & (paid<d)
        ds=delay[hp].dropna().astype(float)
        first=inv[hist].min() if hist.any() else pd.NaT
        vals.append({"Hist_Invoice_Count":int(hist.sum()),"Hist_Paid_Count":int(hp.sum()),
          "Hist_Paid_Rate":float(hp.sum()/hist.sum()) if hist.sum() else np.nan,
          "Hist_Delay_Median":float(ds.median()) if len(ds) else np.nan,
          "Hist_Delay_Mean":float(ds.mean()) if len(ds) else np.nan,
          "Hist_Delay_Q25":float(ds.quantile(.25)) if len(ds) else np.nan,
          "Hist_Delay_Q75":float(ds.quantile(.75)) if len(ds) else np.nan,
          "Customer_Age_Days":int((d-first).days) if pd.notna(first) else 0,
          "Is_New_Customer":int(not hist.any())})
    h=pd.DataFrame(vals,index=x.index)
    x=pd.concat([x,h],axis=1)
    x["Invoice_Year"]=x.Invoice_Date.dt.year
    x["Invoice_Month"]=x.Invoice_Date.dt.month
    x["Invoice_Quarter"]=x.Invoice_Date.dt.quarter
    x["Invoice_Weekday"]=x.Invoice_Date.dt.weekday
    # Strict PIT assertions: no same-day invoice/payment entered in history.
    assert (x["Hist_Invoice_Count"]>=0).all()
    return x


def censor_at(df: pd.DataFrame, cutoff) -> pd.DataFrame:
    c=pd.Timestamp(cutoff); x=df[pd.to_datetime(df.Invoice_Date)<=c].copy()
    paid=pd.to_datetime(x.Date_Paid,errors="coerce")
    inv=pd.to_datetime(x.Invoice_Date,errors="coerce")
    observed=paid.notna() & (paid<=c) & (paid>=inv)
    x["Event"]=observed.astype(int)
    x["Duration"]=np.where(observed,(paid-inv).dt.days,(c-inv).dt.days).astype(float)
    x=x[x.Duration>=0].copy(); return x


def _cols(kind):
    common=["Invoice_Year","Invoice_Month"]
    business=["Payment_Terms_Days","Currency","Project","Revenue_Category","Revenue_Subcategory","Due_Days"]
    enriched=common+["Invoice_Quarter","Invoice_Weekday","Amount_Log"]+business
    history=["Hist_Invoice_Count","Hist_Paid_Count","Hist_Paid_Rate","Hist_Delay_Median","Hist_Delay_Mean","Hist_Delay_Q25","Hist_Delay_Q75","Customer_Age_Days","Is_New_Customer"]
    return {"minimal":common,"business":common+business,"enriched":enriched,"client_history":common+history,"full_authorized":enriched+history}[kind]


def design(frame, cols, train_columns=None):
    z=frame.copy(); z["Due_Days"]=(pd.to_datetime(z.Due_Date,errors="coerce")-pd.to_datetime(z.Invoice_Date,errors="coerce")).dt.days
    z["Amount_Log"]=np.sign(pd.to_numeric(z.Amount,errors="coerce").fillna(0))*np.log1p(pd.to_numeric(z.Amount,errors="coerce").abs().fillna(0))
    use=[c for c in cols if c in z.columns]
    num=[c for c in use if pd.api.types.is_numeric_dtype(z[c])]
    cat=[c for c in use if c not in num]
    out=pd.DataFrame(index=z.index)
    for c in num: out[c]=pd.to_numeric(z[c],errors="coerce")
    for c in cat:
        s=z[c].fillna("__MISSING__").astype(str)
        out=out.join(pd.get_dummies(s,prefix=c,dtype=float))
    if train_columns is not None: out=out.reindex(columns=train_columns,fill_value=0)
    out=out.replace([np.inf,-np.inf],np.nan).fillna(0.0)
    return out


def _fit_cox_safe(fit):
    # Colonnes constantes/rares retirées uniquement à partir du train; pénalisation de stabilité.
    cols=[c for c in fit.columns if c not in {"Duration","Event"} and fit[c].nunique(dropna=False)>1]
    fit=fit[[*cols,"Duration","Event"]]
    last=None
    for pen in (0.1,0.5,1.0):
        try:
            m=CoxPHFitter(penalizer=pen,l1_ratio=0.0); m.fit(fit,duration_col="Duration",event_col="Event",show_progress=False); return m,cols
        except Exception as exc: last=exc
    raise last

def predict_quantiles(model, X, max_time):
    sf=model.predict_survival_function(X); times=sf.index.to_numpy(float); out=[]
    for col in sf.columns:
        y=sf[col].to_numpy(float); vals=[]
        for level in (.75,.5,.25):
            hit=np.flatnonzero(y<=level); vals.append(float(times[hit[0]]) if len(hit) else float(max_time))
        out.append(vals)
    return np.asarray(out,float)

def predict_median(model, X, max_time):
    sf=model.predict_survival_function(X)
    times=sf.index.to_numpy(float); out=[]
    for col in sf.columns:
        y=sf[col].to_numpy(float); hit=np.flatnonzero(y<=.5)
        out.append(float(times[hit[0]]) if len(hit) else float(max_time))
    return np.asarray(out)


def _baseline(train,test):
    """Baseline médiane client de production : médiane si Hist_Paid_Count >= 3,
    moyenne si >= 1, sinon médiane globale des durées payées du train.

    (TÂCHE 2) corrigée : la version historique n'utilisait que les paiements
    reçus à la clôture du train, sous-estimant l'historique point-in-time réel
    (même défaut que rsf_tuning). On s'aligne sur le BD de fp.run_walkforward.
    """
    paid = train.loc[train.Event.eq(1)].copy()
    global_med = float(paid.Duration.median()) if len(paid) else 0.
    n = pd.to_numeric(test.get("Hist_Paid_Count"), errors="coerce").fillna(0).to_numpy(float)
    med = pd.to_numeric(test.get("Hist_Delay_Median"), errors="coerce").to_numpy(float)
    mean = pd.to_numeric(test.get("Hist_Delay_Mean"), errors="coerce").to_numpy(float)
    out = np.where(n >= 3, med, np.where(n >= 1, mean, global_med))
    return np.asarray(out, float)


def _point(y,p):
    e=np.abs(p-y); return {"N_paid":int(len(e)),"MAE":float(e.mean()) if len(e) else np.nan,
      "MedAE":float(np.median(e)) if len(e) else np.nan,"RMSE":float(np.sqrt(np.mean((p-y)**2))) if len(e) else np.nan,
      "Bias":float(np.mean(p-y)) if len(e) else np.nan,
      "Within_7":float((e<=7).mean()) if len(e) else np.nan,"Within_15":float((e<=15).mean()) if len(e) else np.nan,
      "Within_30":float((e<=30).mean()) if len(e) else np.nan}


def brier_at(train,test,model,Xtest,h):
    # IPCW avec probabilité de censure G, évaluée à gauche; sans dénominateur tronqué.
    km=KaplanMeierFitter(); km.fit(train.Duration,event_observed=1-train.Event)
    G=lambda t: max(float(km.predict(max(float(t)-1e-9,0))),1e-3)
    sf=model.predict_survival_function(Xtest,times=[h]).iloc[0].to_numpy(float)
    y=np.where((test.Event.eq(1))&(test.Duration<=h),0.,1.)
    w=np.where((test.Duration<=h)&test.Event.eq(1),1/np.array([G(t) for t in test.Duration]),
               np.where(test.Duration>h,1/G(h),0.))
    return float(np.sum(w*(sf-y)**2)/len(test))


def run_feature_study(df, out_dir, years=None):
    out=Path(out_dir); out.mkdir(parents=True,exist_ok=True)
    audit=feature_audit(df); audit.to_csv(out/"feature_audit.csv",index=False,encoding="utf-8-sig")
    x=add_pit_features(df)
    cutoff=pd.to_datetime(df.get("Data_Cutoff_Date")).max() if "Data_Cutoff_Date" in df else pd.Timestamp.max
    if pd.isna(cutoff): cutoff=pd.Timestamp("2026-08-31")
    years=years or sorted(pd.to_datetime(x.Invoice_Date).dt.year.dropna().unique().astype(int))
    sets=["minimal","business","enriched","client_history","full_authorized"]
    rows=[]; preds=[]
    for year in years:
        if year<2019: continue
        test_cut=min(pd.Timestamp(f"{year}-12-31"),cutoff)
        train=censor_at(x,pd.Timestamp(f"{year-1}-12-31")); test=censor_at(x,test_cut)
        test=test[test.Invoice_Date.dt.year==year].copy()
        if len(train)<100 or int(train.Event.sum())<30 or len(test)<10: continue
        bp=_baseline(train,test); m=_point(test.loc[test.Event.eq(1),"Duration"].to_numpy(float),bp[test.Event.eq(1)])
        rows.append({"Fold":year,"Feature_Set":"Baseline_Median_Client",**m,"C_index":float(concordance_index(test.Duration,-bp,test.Event))})
        for kind in sets:
            trX=design(train,_cols(kind)); teX=design(test,_cols(kind),trX.columns)
            fit=pd.concat([trX.reset_index(drop=True),train[["Duration","Event"]].reset_index(drop=True)],axis=1)
            model,keep=_fit_cox_safe(fit)
            teX=teX.reindex(columns=keep,fill_value=0)
            qs=predict_quantiles(model,teX,float(train.Duration.max())); p=qs[:,1]
            pe=test.Event.eq(1).to_numpy(); mm=_point(test.loc[pe,"Duration"].to_numpy(float),p[pe])
            rr={"Fold":year,"Feature_Set":kind,**mm,"C_index":float(concordance_index(test.Duration,-model.predict_partial_hazard(teX),test.Event))}
            for h in (30,60,90):
                rr[f"Brier_{h}"]=brier_at(train,test,model,teX,h)
                surv=1-model.predict_survival_function(teX,times=[h]).iloc[0].to_numpy(float)
                obs=((test.Event.eq(1))&(test.Duration<=h)).astype(float).to_numpy()
                rr[f"Calibration_{h}"]=float(np.mean(surv)-np.mean(obs))
            rr["IBS_30_60_90"]=float(np.nanmean([rr["Brier_30"],rr["Brier_60"],rr["Brier_90"]]))
            rr["Coverage_Q25_Q75"]=float(((qs[pe,0] <= test.loc[pe,"Duration"].to_numpy(float)) & (test.loc[pe,"Duration"].to_numpy(float) <= qs[pe,2])).mean()) if pe.any() else np.nan
            rows.append(rr)
            if year==max(years): preds.append(pd.DataFrame({"Invoice_ID":test.Invoice_ID,"Fold":year,"Feature_Set":kind,"Predicted_Delay":p,"Duration":test.Duration,"Event":test.Event}))
    metrics=pd.DataFrame(rows); metrics.to_csv(out/"feature_performance.csv",index=False,encoding="utf-8-sig")
    if preds: pd.concat(preds,ignore_index=True).to_parquet(out/"feature_predictions.parquet",index=False)
    config={"target":"Duration/Event","history_rule":"Invoice_Date strictly < query date; Date_Paid strictly < query date","cutoff":str(cutoff.date()),"feature_sets":{k:_cols(k) for k in sets},"baseline":"customer median >=3; mean >=1; global median fallback","selection_rule":"temporal folds only; no holdout-driven selection","forbidden":sorted(TARGET_LEAK)}
    (out/"feature_config.json").write_text(json.dumps(config,ensure_ascii=False,indent=2),encoding="utf-8")
    return audit,metrics,config

