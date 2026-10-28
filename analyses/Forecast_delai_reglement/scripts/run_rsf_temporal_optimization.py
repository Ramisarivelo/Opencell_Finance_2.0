#!/usr/bin/env python
"""Optimisation temporelle interne du RSF, sans utiliser le test final."""
from __future__ import annotations
import argparse, json, sys
from datetime import datetime, timezone
from pathlib import Path
import pandas as pd
ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path: sys.path.insert(0, str(SRC))
from opencell_payment.config import DEFAULT_T9_CONFIG, T9Config
from run_rsf import run as run_rsf
from run_rsf import setup_logging
VERSION = "O2-RSF-TEMPORAL-V1"
CANDIDATES = (
    {"name":"t9_reference","n_trees":150,"max_depth":9,"min_leaf":20},
    {"name":"regularized_depth7","n_trees":200,"max_depth":7,"min_leaf":30},
    {"name":"regularized_leaf40","n_trees":150,"max_depth":9,"min_leaf":40},
    {"name":"stable_depth7_leaf40","n_trees":200,"max_depth":7,"min_leaf":40},
)
def _args():
    p=argparse.ArgumentParser(); p.add_argument("--output",type=Path,default=ROOT/"data"/"o2_rsf_temporal"); p.add_argument("--log-level",default="WARNING"); return p.parse_args()
def _scores(path):
    s=pd.read_csv(path)
    return s.loc[s.block.isin(["selection","calibration"]) & s.method.isin(["B3_CLIENT_MEDIAN","KM_P50","RSF_P50"]) & s.n_evaluated.gt(0)].copy()
def _aggregate(scores,candidate):
    rows={**candidate}; selection=scores.loc[scores.block.eq("selection")]
    for block in ("S1","S2"):
        part=selection.loc[selection.fold_id.eq(block)]
        for method in ("B3_CLIENT_MEDIAN","KM_P50","RSF_P50"):
            found=part.loc[part.method.eq(method)]
            if found.empty: continue
            v=found.iloc[0]
            rows[f"{block}_{method}_mae_days"]=float(v.mae_days)
            rows[f"{block}_{method}_gain_vs_B3"]=float(v.mae_gain_vs_B3)
            rows[f"{block}_{method}_bias_days"]=float(v.bias_days)
            rows[f"{block}_{method}_within15"]=float(v.share_within_15_days)
    rsf=[rows.get(f"{b}_RSF_P50_mae_days") for b in ("S1","S2")]; b3=[rows.get(f"{b}_B3_CLIENT_MEDIAN_mae_days") for b in ("S1","S2")]; km=[rows.get(f"{b}_KM_P50_mae_days") for b in ("S1","S2")]
    if all(x is not None for x in rsf+b3):
        rows["mean_rsf_mae_days"]=sum(rsf)/2; rows["mean_b3_mae_days"]=sum(b3)/2; rows["mean_gain_vs_B3"]=1.0-rows["mean_rsf_mae_days"]/rows["mean_b3_mae_days"]
        rows["rsf_improves_both_blocks"]=all(rows[f"{b}_RSF_P50_mae_days"]<=rows[f"{b}_B3_CLIENT_MEDIAN_mae_days"] for b in ("S1","S2"))
    if all(x is not None for x in rsf+km): rows["mean_gain_vs_KM"]=1.0-(sum(rsf)/2)/(sum(km)/2)
    return rows
def main():
    args=_args(); args.output.mkdir(parents=True,exist_ok=True); all_rows=[]; run_summaries=[]
    dataset=pd.read_csv(DEFAULT_T9_CONFIG.t6_dataset_csv_path,low_memory=False); test_rows=int(dataset.block.astype("string").eq("test").sum())
    for candidate in CANDIDATES:
        name=candidate["name"]; out=args.output/name; reports=out/"reports"
        config=T9Config(t9_dir=out/"t9",reports_dir=reports,figures_dir=reports/"figures",rsf_version=f"{VERSION}-{name}",n_trees=candidate["n_trees"],max_depth=candidate["max_depth"],min_leaf=candidate["min_leaf"],log_level=args.log_level)
        setup_logging(reports,args.log_level); summary=run_rsf(config); scores=_scores(out/"t9"/"t9_rsf_scores_dev.csv"); row=_aggregate(scores,candidate); row.update(version=VERSION,test_rows_in_source_excluded=test_rows,test_scores_present=bool(scores.block.eq("test").any()),run_id=summary.get("run_id")); all_rows.append(row); run_summaries.append({"name":name,"summary":summary})
    results=pd.DataFrame(all_rows).sort_values(["rsf_improves_both_blocks","mean_gain_vs_B3","mean_rsf_mae_days"],ascending=[False,False,True],kind="mergesort").reset_index(drop=True); results.insert(0,"rank",range(1,len(results)+1)); results.to_csv(args.output/"o2_rsf_temporal_scores.csv",index=False); selected=results.iloc[0].to_dict() if not results.empty else None
    report={"version":VERSION,"generated_at":datetime.now(timezone.utc).isoformat(),"protocol":{"development_blocks":["selection","calibration"],"selection_blocks":["S1","S2"],"test_rows_in_source":test_rows,"test_used_for_fit_or_score":False,"test_scores_present":bool(results.test_scores_present.any())},"candidates":CANDIDATES,"selected_by_internal_rule":selected,"run_summaries":run_summaries,"decision":"Aucun candidat ne remplace la baseline si rsf_improves_both_blocks est faux." if selected and not bool(selected.get("rsf_improves_both_blocks")) else "Candidat admissible pour une validation externe ultérieure."}
    (args.output/"o2_rsf_temporal_report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2,default=str),encoding="utf-8"); print(results.to_string(index=False)); print(f"\nTEST_ROWS_SOURCE={test_rows}; TEST_USED=False"); print(f"RAPPORT={args.output/'o2_rsf_temporal_report.json'}"); return 0
if __name__=="__main__": raise SystemExit(main())
