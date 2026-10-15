# -*- coding: utf-8 -*-
"""Audit final du pipeline de prédiction du délai de règlement.

Exécution :  .\\.venv\\Scripts\\python.exe -X utf8 tools\\run_final_audit.py

Produit, sous data/outputs/audit_final/ :
  - walkforward (8 plis temporels 2019->2026, features PIT recalculées par pli)
  - métriques poolées (ponctuel, distributions, C-index, couverture, Brier, IRS,
    calibration), bootstrap 95%, analyse par sous-groupes, nouveaux clients
  - sélection du modèle final (règle conservative >= 2 % MAE)
  - prédictions par facture (pred_df.parquet) et bundle reproductible
  - démonstration de la fonction publique predict_payment_delay()
"""
import json
import os
import sys
import time

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import src.prediction.final_pipeline as fp

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "outputs", "audit_final")
os.makedirs(OUT, exist_ok=True)


def to_native(x):
    if isinstance(x, (np.floating,)):
        return float(x)
    if isinstance(x, (np.integer,)):
        return int(x)
    if isinstance(x, np.bool_):
        return bool(x)
    return x


def save_json(name, obj):
    with open(os.path.join(OUT, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False, default=str)
    print("écrit :", name)


def df_to_json(path, df):
    df.to_json(path, orient="records", force_ascii=False, date_format="iso")


def sha256_file(path):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def build_run_meta(df, dataset_path, raw_rows, pred_path=None):
    """Manifeste de reproduction : provenance des donnees et versions reelles.

    Ecrit a chaque execution d'audit sous ``run_meta.json`` (cf.
    docs/ETAT_INITIAL_DATA_SCIENCE.md, probleme P0 n° 4).
    """
    import platform
    from datetime import datetime, timezone

    def _ver(mod):
        try:
            return __import__(mod).__version__
        except Exception:
            return None

    meta = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "generator": "analyses/tools/run_final_audit.py",
        "pipeline_version": getattr(fp, "VERSION", None),
        "metric_convention": getattr(fp, "BRIER_CONVENTION", None),
        "metric_note": ("Brier/IBS poolés recalculables sans ré-entrainement via "
                        "tools/recompute_brier_metrics.py ; voir "
                        "docs/AUDIT_METRIQUES_SURVIE.md"),
        "python": platform.python_version(),
        "packages": {m: _ver(m) for m in
                     ["numpy", "pandas", "lifelines", "sksurv", "sklearn"]},
        "horizons": [30, 60, 90],
        "dataset": {
            "path": os.path.relpath(dataset_path, ROOT).replace("\\", "/"),
            "sha256": sha256_file(dataset_path),
            "rows_raw": int(raw_rows),
            "rows_eligible": int(len(df)),
            "paid": int((df["Event"] == 1).sum()),
            "censored": int((df["Event"] == 0).sum()),
            "cutoff": str(pd.to_datetime(df["Data_Cutoff_Date"]).max().date()),
        },
    }
    if pred_path and os.path.exists(pred_path):
        try:
            import pyarrow.parquet as pq
            n_pred = int(pq.ParquetFile(pred_path).metadata.num_rows)
        except Exception:
            n_pred = int(len(pd.read_parquet(pred_path)))
        meta["pred_df"] = {
            "path": os.path.relpath(pred_path, ROOT).replace("\\", "/"),
            "sha256": sha256_file(pred_path),
            "rows": n_pred,
        }
    return meta


def main():
    t_start = time.time()

    dataset_path = os.path.join(ROOT, "data", "processed", "survival_dataset.parquet")
    df = pd.read_parquet(dataset_path)
    raw_rows = len(df)
    for c in ["Invoice_Date", "Date_Paid", "Data_Cutoff_Date"]:
        df[c] = pd.to_datetime(df[c], errors="coerce")
    df = df[df["Survival_Eligible"].astype(bool)].copy()
    for c in ["Customer_Historical_Invoice_Count", "Customer_Historical_Mean_Payment_Delay"]:
        if c in df.columns:
            df = df.drop(columns=c)

    # --- 1. marche en avant complète ---
    print("== Walk-forward 8 plis ==")
    res = fp.run_walkforward(df, n_boot=200, verbose=True, rsf_trees=40)

    # --- 2. analyse poolée ---
    print("\n== Analyse poolée ==")
    analysis = fp.pooled_analysis(res)
    comp = analysis["pooled_point"]
    print(comp.round(2).to_string())

    # --- 3. bootstrap ---
    models = ["Baseline_Globale", "Baseline_Moyenne_Client", "Baseline_Mediane_Client"]
    cols = ["BG", "BM", "BD"]
    for n in sorted(set(c.replace("Q50_", "") for c in analysis["pred_df"].columns if c.startswith("Q50_"))):
        models.append("Q50_" + n)
        cols.append("Q50_" + n)
    boot = fp.bootstrap_ci(analysis["pred_paid"], models, cols, n_boot=200)

    # --- 4. erreurs par sous-groupe ---
    err = fp.error_analysis(analysis)

    # --- 5. sélection du modèle final ---
    sel = fp.select_final_model(comp, analysis)
    print("\nSélection :", sel)

    # --- 6. sauvegardes ---
    save_json("fold_definitions.json", res["fold_defs"])
    save_json("fold_metrics.json", res["fold_metrics"])
    save_json("fold_detail.json", res["fold_detail"])
    save_json("fold_brier.json", res["fold_brier"])
    save_json("fold_calibration.json", res["fold_cal"])
    df_to_json(os.path.join(OUT, "pooled_point.json"), comp.reset_index())
    df_to_json(os.path.join(OUT, "pooled_expectation.json"), analysis["pooled_expectation"].reset_index())
    save_json("c_index.json", {k: to_native(v) for k, v in analysis["c_index"].items()})
    save_json("coverage.json", {k: {kk: to_native(vv) for kk, vv in (v.items() if isinstance(v, dict) else {"val": v}.items()) if isinstance(kk, str)} for k, v in analysis["coverage"].items()})
    save_json("brier.json", {f"{k[0]}__{k[1]}": to_native(v) for k, v in analysis["brier"].items()})
    save_json("ibs.json", {k: to_native(v) for k, v in analysis["ibs"].items()})
    save_json("calibration.json", {f"{k[0]}__{k[1]}": to_native(v) for k, v in analysis["calibration"].items()})
    df_to_json(os.path.join(OUT, "bootstrap_ci.json"), boot)
    save_json("error_analysis.json", json.loads(json.dumps(err, default=str)))
    save_json("selection.json", sel)

    res["pred_df"].to_parquet(os.path.join(OUT, "pred_df.parquet"), index=False)
    print("écrit : pred_df.parquet (%d lignes)" % len(res["pred_df"]))
    save_json("run_meta.json", build_run_meta(
        df, dataset_path, raw_rows, os.path.join(OUT, "pred_df.parquet")))

    # --- 7. bundle reproductible ---
    fp.save_bundle(res, {"pooled_point": comp, "bootstrap": boot, "error_analysis": err,
                         "c_index": analysis["c_index"], "coverage": analysis["coverage"],
                         "brier": analysis["brier"], "ibs": analysis["ibs"],
                         "calibration": analysis["calibration"]},
                   sel, out_dir=os.path.join(ROOT, "models", "final_engine"))
    print("écrit : models/final_engine/bundle.pkl + bundle_metadata.json")

    # --- 8. démonstration predict_payment_delay ---
    demo = fp.predict_payment_delay(
        pd.DataFrame({
            "End_Customer": ["ACME", "NOUVEAU_CLIENT_X"],
            "Invoice_Date": ["2026-09-15", "2026-09-15"],
            "Amount": [5000.0, 1200.0],
            "Payment_Terms": ["30_days", "60_days"],
            "Payment_Terms_Days": [30, 60],
            "Revenue_Category": ["License", "Services"],
        }),
        cutoff_date="2026-08-31",
        forecast_end_date="2027-03-31",
    )
    demo.to_csv(os.path.join(OUT, "demo_prediction.csv"), index=False)
    print("écrit : demo_prediction.csv")

    summary = {
        "dataset": {"rows": int(len(df)), "paid": int((df["Event"] == 1).sum()),
                    "censored": int((df["Event"] == 0).sum()),
                    "cutoff": str(df["Data_Cutoff_Date"].max().date())},
        "runtime_s": round(time.time() - t_start, 1),
        "selection": {k: to_native(v) if not isinstance(v, list) else v for k, v in sel.items()},
    }
    save_json("summary.json", summary)
    print("\nTerminé en %.1f s" % summary["runtime_s"])


if __name__ == "__main__":
    main()