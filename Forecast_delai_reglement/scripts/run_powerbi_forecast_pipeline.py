"""Pipeline on-demand Power BI -> baseline Forecast, sans publication."""
from __future__ import annotations
import argparse, json, subprocess, sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from pathlib import Path
import pandas as pd
ROOT=Path(__file__).resolve().parents[1]

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--cutoff',default='2026-09-30'); ap.add_argument('--source',type=Path); ap.add_argument('--refresh',action='store_true'); ap.add_argument('--output',type=Path,default=ROOT/'data'/'outputs'/'forecast_pipeline'); args=ap.parse_args()
    source=args.source or (ROOT/'data'/'raw'/'powerbi'/'Fact_Revenue.parquet')
    if args.refresh:
        cmd=[sys.executable,str(ROOT/'src'/'src'/'powerbi'/'extraction.py'),'--output-dir',str(source.parent)]
        subprocess.run(cmd,check=True,cwd=str(ROOT/'src'/'src'/'powerbi'))
    if not source.exists(): raise FileNotFoundError(f'Extraction introuvable: {source}')
    from opencell_integration.prediction_adapter import predict_baseline_shadow
    frame=pd.read_parquet(source) if source.suffix.lower()=='.parquet' else pd.read_excel(source)
    dates=pd.to_datetime(frame['Invoice date'],errors='coerce'); mask=frame['Source'].astype('string').str.strip().str.casefold().eq('forecast') & frame['Payment status'].astype('string').str.strip().str.casefold().eq('unpaid') & dates.gt(pd.Timestamp(args.cutoff))
    eligible=frame.loc[mask].copy(); result=predict_baseline_shadow(eligible,frame,pd.Timestamp(args.cutoff)); args.output.mkdir(parents=True,exist_ok=True); result.to_csv(args.output/'forecast_predictions_shadow.csv',index=False,encoding='utf-8-sig'); meta={'source':str(source),'cutoff':args.cutoff,'source_rows':len(frame),'eligible_rows':len(eligible),'predicted_rows':int(result['Predicted payment date'].notna().sum()),'publication_authorized':False,'date_paid_written':False,'mode':'OMBRE_BASELINE'}; (args.output/'manifest.json').write_text(json.dumps(meta,indent=2,ensure_ascii=False),encoding='utf8'); print(json.dumps(meta,ensure_ascii=False))
if __name__=='__main__': main()



