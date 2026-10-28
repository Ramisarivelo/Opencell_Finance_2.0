#!/usr/bin/env python
"""Optimisation temporelle interne de Cox, sans utiliser le test final."""
from __future__ import annotations
import argparse, json, sys
from datetime import datetime, timezone
from pathlib import Path
import pandas as pd
ROOT=Path(__file__).resolve().parents[1]; SRC=ROOT/"src"
if str(SRC) not in sys.path: sys.path.insert(0,str(SRC))
from opencell_payment.config import DEFAULT_T8_CONFIG, T8Config
from run_cox import run as run_cox
from run_cox import setup_logging
VERSION="O2-COX-TEMPORAL-V1"
CANDIDATES=(
 {"name":"t8_reference","penalty":1.0},
 {"name":"penalty_0_25","penalty":0.25},
 {"name":"penalty_3","penalty":3.0},
 {"name":"penalty_10","penalty":10.0},
)
def _args():
 p=argparse.ArgumentParser(); p.add_argument("--output",type=Path,default=ROOT/"data"/"o2_cox_temporal"); p.add_argument("--log-level",default="WARNING"); return p.parse_args()
def _scores(path):
 s=pd.read_csv(path)
 return s.loc[s.block.isin(["selection","calibration"]) & s.method.isin(["B3_CLIENT_MEDIAN","KM_P50","COX_P50"]) & s.n_evaluated.gt(0)].copy()
def _aggregate(scores,candidate):
 rows={**candidate}; selection=scores.loc[scores.block.eq("selection")]
 for block in ("S1","S2"):
  part=selection.loc[selection.fold_id.eq(block)]
  for method in ("B3_CLIENT_MEDIAN","KM_P50","COX_P50"):
   found=part.loc[part.method.eq(method)]
   if found.empty: continue
   v=found.iloc[0]
   rows[f"{block}_{method}_mae_days"]=float(v.mae_days); rows[f"{block}_{method}_medae_days"]=float(v.medae_days); rows[f"{block}_{method}_rmse_days"]=float(v.rmse_days); rows[f"{block}_{method}_gain_vs_B3"]=float(v.mae_gain_vs_B3); rows[f"{block}_{method}_bias_days"]=float(v.bias_days); rows[f"{block}_{method}_within15"]=float(v.share_within_15_days)
 c=[rows.get(f"{b}_COX_P50_mae_days") for b in ("S1","S2")]; b=[rows.get(f"{b}_B3_CLIENT_MEDIAN_mae_days") for b in ("S1","S2")]; k=[rows.get(f"{b}_KM_P50_mae_days") for b in ("S1","S2")]
 if all(x is not None for x in c+b):
  rows["mean_cox_mae_days"]=sum(c)/2; rows["mean_b3_mae_days"]=sum(b)/2; rows["mean_gain_vs_B3"]=1.0-rows["mean_cox_mae_days"]/rows["mean_b3_mae_days"]; rows["cox_improves_both_blocks"]=all(rows[f"{b}_COX_P50_mae_days"]<=rows[f"{b}_B3_CLIENT_MEDIAN_mae_days"] for b in ("S1","S2"))
 if all(x is not None for x in c+k): rows["mean_gain_vs_KM"]=1.0-(sum(c)/2)/(sum(k)/2)
 return rows
def main():
 args=_args(); args.output.mkdir(parents=True,exist_ok=True); all_rows=[]; summaries=[]
 dataset=pd.read_csv(DEFAULT_T8_CONFIG.t6_dataset_csv_path,low_memory=False); test_rows=int(dataset.block.astype("string").eq("test").sum())
 for candidate in CANDIDATES:
  name=candidate["name"]; out=args.output/name; reports=out/"reports"
  config=T8Config(t8_dir=out/"t8",reports_dir=reports,figures_dir=reports/"figures",cox_version=f"{VERSION}-{name}",penalty=float(candidate["penalty"]),log_level=args.log_level)
  setup_logging(reports,args.log_level); summary=run_cox(config); scores=_scores(out/"t8"/"t8_cox_scores_dev.csv"); row=_aggregate(scores,candidate); row.update(version=VERSION,test_rows_in_source_excluded=test_rows,test_scores_present=bool(scores.block.eq("test").any()),run_id=summary.get("run_id")); all_rows.append(row); summaries.append({"name":name,"summary":summary})
 results=pd.DataFrame(all_rows).sort_values(["cox_improves_both_blocks","mean_gain_vs_B3","mean_cox_mae_days"],ascending=[False,False,True],kind="mergesort").reset_index(drop=True); results.insert(0,"rank",range(1,len(results)+1)); results.to_csv(args.output/"o2_cox_temporal_scores.csv",index=False); selected=results.iloc[0].to_dict() if not results.empty else None
 report={"version":VERSION,"generated_at":datetime.now(timezone.utc).isoformat(),"protocol":{"development_blocks":["selection","calibration"],"selection_blocks":["S1","S2"],"test_rows_in_source":test_rows,"test_used_for_fit_or_score":False,"test_scores_present":bool(results.test_scores_present.any())},"candidates":CANDIDATES,"selected_by_internal_rule":selected,"run_summaries":summaries,"decision":"Aucun candidat ne remplace la baseline si cox_improves_both_blocks est faux." if selected and not bool(selected.get("cox_improves_both_blocks")) else "Candidat admissible pour une validation externe ultérieure."}
 (args.output/"o2_cox_temporal_report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2,default=str),encoding="utf-8"); print(results.to_string(index=False)); print(f"\nTEST_ROWS_SOURCE={test_rows}; TEST_USED=False"); print(f"RAPPORT={args.output/'o2_cox_temporal_report.json'}"); return 0
if __name__=="__main__": raise SystemExit(main())
