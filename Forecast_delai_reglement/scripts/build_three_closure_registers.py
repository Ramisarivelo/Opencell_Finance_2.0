"""Prépare trois registres de clôture à partir du snapshot Power BI disponible.

Les clôtures sont des replays historiques as-of ; elles ne sont pas marquées
comme validation prospective tant qu'une extraction postérieure ne contient pas
les paiements Forecast correspondants.
"""
from __future__ import annotations
import json
from pathlib import Path
import sys
import pandas as pd
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from opencell_integration.prediction_adapter import predict_baseline_shadow
SOURCE=ROOT/'data'/'raw'/'powerbi'/'Fact_Revenue.parquet'
OUT=ROOT/'data'/'t15'/'three_closures'
CLOSURES=('2026-07-31','2026-08-31','2026-09-30')

def main():
    frame=pd.read_parquet(SOURCE)
    frame['Invoice date']=pd.to_datetime(frame['Invoice date'],errors='coerce')
    frame['Date paid']=pd.to_datetime(frame['Date paid'],errors='coerce')
    reports=[]
    for value in CLOSURES:
        cutoff=pd.Timestamp(value)
        source=frame.copy()
        mask=source['Source'].astype('string').str.strip().str.casefold().eq('forecast') & source['Payment status'].astype('string').str.strip().str.casefold().eq('unpaid') & source['Invoice date'].gt(cutoff)
        eligible=source.loc[mask].copy()
        predicted=predict_baseline_shadow(eligible,source,cutoff)
        folder=OUT/cutoff.strftime('%Y-%m-%d'); folder.mkdir(parents=True,exist_ok=True)
        predicted.to_csv(folder/'predictions_shadow.csv',index=False,encoding='utf-8-sig')
        observed_forecast=int(predicted['Date paid'].notna().sum()) if 'Date paid' in predicted else 0
        report={'closing':value,'source_rows':len(source),'eligible_forecast_rows':len(eligible),'predicted_rows':int(predicted['Predicted payment date'].notna().sum()),'observed_forecast_payments':observed_forecast,'prospective_status':'NOT_OBSERVED_REPLAY_ONLY','source_paid_max':str(frame['Date paid'].max().date()) if frame['Date paid'].notna().any() else None,'publication_authorized':False,'reason':'les predictions sont recalculées après coup et aucun paiement Forecast correspondant n’est observé dans le snapshot'}
        (folder/'report.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf8'); reports.append(report)
    summary={'closures':reports,'distinct_closures':len(reports),'prospective_closures_observed':0,'prospective_payments_observed':0,'publication_authorized':False,'status':'BLOCKED_REPLAY_ONLY'}
    OUT.mkdir(parents=True,exist_ok=True); (OUT/'summary.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False),encoding='utf8'); print(json.dumps(summary,ensure_ascii=False))
if __name__=='__main__': main()




