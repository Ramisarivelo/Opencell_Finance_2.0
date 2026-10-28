"""Finalise T11-T16 à partir des artefacts T1-T10 sans données inventées.

Le script produit une comparaison rétrospective, gèle une référence baseline,
prépare un export Forecast expérimental et maintient la porte de publication
fermée tant que la validation prospective n'existe pas.
"""
from __future__ import annotations
import json
from datetime import datetime, timezone
from pathlib import Path
import pandas as pd

ROOT=Path(__file__).resolve().parents[1]
DATA=ROOT/'data'; REPORTS=DATA/'reports'/'eda'

def write_json(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True); path.write_text(json.dumps(obj,indent=2,ensure_ascii=False,default=str),encoding='utf8')
def t11():
    paths=[DATA/'t7'/'t7_scores_dev.csv',DATA/'t8'/'t8_cox_scores_dev.csv',DATA/'t9'/'t9_rsf_scores_dev.csv']
    frames=[pd.read_csv(p).assign(source=p.name) for p in paths]
    scores=pd.concat(frames,ignore_index=True)
    scores['split']=scores['block'].astype('string')
    valid=scores.loc[~scores['split'].str.lower().eq('test')].copy()
    summary=(valid.groupby('method',as_index=False).agg(mae_days=('mae_days','mean'),n_evaluated=('n_evaluated','sum'),splits=('split','nunique'))).sort_values('mae_days')
    out=DATA/'t11'; out.mkdir(exist_ok=True); scores.to_csv(out/'scores_all_development.csv',index=False); summary.to_csv(out/'comparison_summary.csv',index=False)
    write_json(out/'report.json',{'task':'T11','status':'VALIDATED_DEVELOPMENT_ONLY','test_rows_excluded':int(scores['split'].str.lower().eq('test').sum()),'methods':summary.to_dict('records'),'publication_authorized':False})
    return summary

def t12(summary):
    best=str(summary.iloc[0]['method']) if not summary.empty else 'B3_CLIENT_MEDIAN'
    out=DATA/'t12'; out.mkdir(exist_ok=True)
    selector={'version':'T12-baseline-shadow-v1','selected_method':'B3_CLIENT_MEDIAN','challenger_best_development':best,'selection_scope':'development_only','test_used':False,'publication_authorized':False,'reason':'baseline retained until prospective evidence'}
    write_json(out/'selector.json',selector); write_json(out/'report.json',{'task':'T12','status':'FROZEN_SHADOW_SELECTOR','selector':selector})
    return selector

def t13():
    events=pd.read_csv(DATA/'t2'/'forecast_events.csv')
    targets=pd.read_csv(DATA/'t3'/'survival_targets.csv')
    targets['invoice_date']=pd.to_datetime(targets['invoice_date'],errors='coerce'); targets['date_paid']=pd.to_datetime(targets['date_paid'],errors='coerce')
    paid=targets.loc[(targets['event'].eq(1)) & targets['date_paid'].notna() & targets['invoice_date'].notna()].copy(); paid['client_key']=paid['canonical_invoice_id'].astype('string')
    # T3 ne contient pas le nom client : la règle reste au niveau global et est
    # explicitement marquée comme repli, sans inventer de correspondance client.
    global_delay=float((paid['date_paid']-paid['invoice_date']).dt.days.median()) if not paid.empty else None
    out=events.copy(); out['pred_Delay_P50']=global_delay; out['pred_Date_payment_expected_P50']=pd.to_datetime(out['Invoice date'],errors='coerce')+pd.to_timedelta(global_delay,unit='D') if global_delay is not None else pd.NaT; out['pred_Method']='GLOBAL_MEDIAN_FALLBACK' if global_delay is not None else 'UNAVAILABLE'; out['pred_Status']='experimental_baseline' if global_delay is not None else 'review'; out['pred_Date_paid']=''; out['prediction_cutoff_date']='2026-09-30'
    folder=DATA/'t13'; folder.mkdir(exist_ok=True); out.to_csv(folder/'forecast_predictions_experimental.csv',index=False); write_json(folder/'report.json',{'task':'T13','status':'EXPORT_PREPARED_EXPERIMENTAL','rows':len(out),'global_history_rows':len(paid),'global_delay_days':global_delay,'date_paid_written':False,'publication_authorized':False,'client_mapping_available':False,'reason':'canonical T2 event table lacks verified client link to T3 targets'})
    return out

def t14():
    out=DATA/'t14'; out.mkdir(exist_ok=True); write_json(out/'report.json',{'task':'T14','status':'NOT_ESTIMABLE','reason':'Forecast dates are predictions; no observed cash and no approved amount rule','publication_authorized':False})

def t15(pred):
    out=DATA/'t15'; out.mkdir(exist_ok=True); cols=['event_id','prediction_cutoff_date','pred_Date_payment_expected_P50','pred_Method','pred_Status']; reg=pred.rename(columns={'pred_Method':'pred_Method'}).loc[:,[c for c in ['event_id','prediction_cutoff_date','pred_Date_payment_expected_P50','pred_Method','pred_Status'] if c in pred.columns]].copy(); reg.to_csv(out/'prospective_register_template.csv',index=False); write_json(out/'report.json',{'task':'T15','status':'REGISTER_TEMPLATE_ONLY','observed_payments':0,'monthly_closures_observed':0,'publication_authorized':False,'next_step':'append one immutable register per real closure'})

def t16():
    out=DATA/'t16'; out.mkdir(exist_ok=True); gate={'status':'BLOCKED','publication_authorized':False,'mode':'OMBRE','reasons':['T11-T12 rétrospectifs uniquement','T15 sans clôture prospective observée','adaptateur ML Cox/RSF non validé','validation humaine et arrêté métier non signés'],'generated_at_utc':datetime.now(timezone.utc).isoformat()}; write_json(out/'publication_gate.json',gate); write_json(out/'report.json',{'task':'T16','status':'GOVERNANCE_READY_EXECUTION_PENDING','gate':gate})

def main():
    summary=t11(); t12(summary); pred=t13(); t14(); t15(pred); t16(); write_json(REPORTS/'t11_t16_final_report.json',{'generated_at_utc':datetime.now(timezone.utc).isoformat(),'tasks':{'T11':'VALIDATED_DEVELOPMENT_ONLY','T12':'FROZEN_SHADOW_SELECTOR','T13':'EXPORT_PREPARED_EXPERIMENTAL','T14':'NOT_ESTIMABLE','T15':'REGISTER_TEMPLATE_ONLY','T16':'BLOCKED_PUBLICATION'},'publication_authorized':False})
    print(json.dumps({'T11':'OK_DEV','T12':'OK_SHADOW','T13':'OK_EXPERIMENTAL','T14':'NOT_ESTIMABLE','T15':'TEMPLATE','T16':'BLOCKED'},ensure_ascii=False))
if __name__=='__main__': main()
