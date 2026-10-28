"""Prépare ou exécute la première clôture prospective réelle T15.

Par défaut, le script prépare seulement un plan. Avec --execute, il exige que
la date réelle de l'ordinateur soit au moins l'arrêté : aucune simulation de
clôture future n'est autorisée. L'exécution est en lecture seule vis-à-vis de
Power BI et ne publie aucune écriture.
"""
from __future__ import annotations
import argparse, hashlib, json, shutil, sys
from datetime import date, datetime, timezone
from pathlib import Path
import pandas as pd
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from opencell_integration.prediction_adapter import predict_baseline_shadow

def sha256(path: Path)->str:
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
    return h.hexdigest()

def main()->int:
    ap=argparse.ArgumentParser()
    ap.add_argument('--cutoff',default='2026-10-31',help='dernier jour du mois')
    ap.add_argument('--source',type=Path,default=ROOT/'data'/'raw'/'powerbi'/'Fact_Revenue.parquet')
    ap.add_argument('--execute',action='store_true',help='exécute seulement à partir de la date réelle de clôture')
    args=ap.parse_args()
    cutoff=pd.Timestamp(args.cutoff)
    if cutoff.day != cutoff.days_in_month: raise SystemExit('Erreur: --cutoff doit être le dernier jour du mois.')
    folder=ROOT/'data'/'t15'/'prospective_closures'/cutoff.strftime('%Y-%m-%d'); folder.mkdir(parents=True,exist_ok=True)
    now=datetime.now(timezone.utc)
    plan={'task':'T15','closure_date':cutoff.date().isoformat(),'mode':'EXECUTION' if args.execute else 'PREPARATION','created_at_utc':now.isoformat(),'publication_authorized':False,'date_paid_written':False,'source':str(args.source)}
    if not args.execute:
        plan.update({'status':'WAITING_FOR_CUTOFF','next_action':f"Le {cutoff.date().isoformat()}, exécuter avec --execute sur l'extraction gelée du jour.",'controls':['snapshot hash','Forecast/Unpaid future','scenario date coherence','no Date paid leakage','no publication']})
        (folder/'plan.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2),encoding='utf8')
        print(json.dumps(plan,ensure_ascii=False,indent=2)); return 0
    if date.today() < cutoff.date():
        plan.update({'status':'BLOCKED_BEFORE_CUTOFF','reason':'La clôture réelle n’est pas encore arrivée; aucune prédiction prospective ne peut être générée maintenant.'})
        (folder/'plan.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2),encoding='utf8')
        print(json.dumps(plan,ensure_ascii=False,indent=2)); return 2
    if not args.source.exists(): raise SystemExit(f'Extraction introuvable: {args.source}')
    source_copy=folder/'source_snapshot.parquet'; shutil.copy2(args.source,source_copy); source_hash=sha256(source_copy)
    frame=pd.read_parquet(source_copy)
    invoice=pd.to_datetime(frame['Invoice date'],errors='coerce')
    mask=(frame['Source'].astype('string').str.strip().str.casefold()=='forecast') & (frame['Payment status'].astype('string').str.strip().str.casefold()=='unpaid') & invoice.gt(cutoff)
    eligible=frame.loc[mask].copy()
    predictions=predict_baseline_shadow(eligible,frame,cutoff)
    out=pd.DataFrame({'event_id':predictions['event_id'],'scenario':predictions.get('Scenario',pd.Series('UNKNOWN',index=predictions.index)),'client_id':predictions['End customer'],'invoice_id':predictions['Invoice ID'],'invoice_date':pd.to_datetime(predictions['Invoice date']).dt.date.astype('string'),'prediction_cutoff_date':cutoff.date().isoformat(),'predicted_payment_date':pd.to_datetime(predictions['Predicted payment date']).dt.date.astype('string'),'prediction_method':predictions['Prediction method'],'prediction_status':predictions['Prediction status'],'source_snapshot':str(source_copy),'source_sha256':source_hash,'prediction_code_version':predictions['Model version']})
    out.to_csv(folder/'register.csv',index=False,encoding='utf-8-sig')
    plan.update({'status':'READY_FOR_OBSERVATION','source_rows':int(len(frame)),'eligible_rows':int(len(eligible)),'predicted_rows':int(out['predicted_payment_date'].notna().sum()),'source_sha256':source_hash,'register':str(folder/'register.csv'),'observation_required':True})
    (folder/'plan.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2),encoding='utf8'); print(json.dumps(plan,ensure_ascii=False,indent=2)); return 0
if __name__=='__main__': raise SystemExit(main())

