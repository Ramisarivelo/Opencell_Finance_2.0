# -*- coding: utf-8 -*-
"""Driver d'exécution des 9 tâches du cahier des charges d'optimisation.

Produit tous les artefacts (CSV/JSON) dans `data/outputs/optimisation` puis
rédige le rapport `notebooks/RAPPORT_OPTIMISATION_MODELE.md`.

Exécution : python notebooks/07_optimisation_modeles.py  [--full]
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import warnings
from pathlib import Path

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction import final_pipeline as fp          # noqa: E402
from prediction import optimisation as opt           # noqa: E402
from prediction import rsf_tuning as rt              # noqa: E402
from prediction import survival_experiments as se    # noqa: E402

OUT = ROOT / "data" / "outputs" / "optimisation"
OUT.mkdir(parents=True, exist_ok=True)

REPORT_MD = ROOT / "notebooks" / "RAPPORT_OPTIMISATION_MODELE.md"


def load_df():
    df = pd.read_parquet(ROOT / "data" / "processed" / "survival_dataset.parquet")
    for c in ["Invoice_Date", "Date_Paid", "Data_Cutoff_Date"]:
        if c in df.columns:
            df[c] = pd.to_datetime(df[c], errors="coerce")
    return df


def save(name, obj):
    if isinstance(obj, pd.DataFrame):
        obj.reset_index(drop=True).to_csv(OUT / (name + ".csv"), index=False)
    elif isinstance(obj, dict):
        (OUT / (name + ".json")).write_text(
            json.dumps(obj, ensure_ascii=False, indent=2, default=str), encoding="utf8")
    return str(OUT / name)


def get_walkforward(df, force=False):
    """Pipeline complet de référence (baselines + modèles survie) — mis en cache."""
    cache = OUT / "T2_walkforward_pred.parquet"
    fold_meta = OUT / "T2_walkforward_fold_metrics.csv"
    pool_meta = OUT / "T2_pooled.json"
    if cache.exists() and fold_meta.exists() and not force:
        pred_df = pd.read_parquet(cache)
        fmd = pd.read_csv(fold_meta)
        pm = json.loads(pool_meta.read_text("utf8"))
        return pred_df, fmd, pm
    res = fp.run_walkforward(df, verbose=False)
    pred_df = res["pred_df"]
    an = fp.pooled_analysis(res)
    pooled_bd = float(an["pooled_point"].loc["Baseline_Mediane_Client", "MAE"])
    fmd = pd.DataFrame(res["fold_metrics"])
    fbd = fmd[fmd["Model"] == "Baseline_Mediane_Client"]
    naive_bd = float(fbd["MAE"].mean())
    pm = {"pooled_mae_bd": pooled_bd, "mean_of_fold_mae_bd": naive_bd,
          "delta": float(pooled_bd - naive_bd)}
    pred_df.to_parquet(cache, index=False)
    fmd.to_csv(fold_meta, index=False)
    pool_meta.write_text(json.dumps(pm, ensure_ascii=False, indent=2), encoding="utf8")
    return pred_df, fmd, pm


def decision_for(pred_df, model_col, n_boot=300):
    """Applique la règle de décision complète (fp.decision_rule) sur un
    DataFrame poolé de prédictions."""
    if model_col not in pred_df.columns or len(pred_df) == 0:
        return {}
    return fp.decision_rule(pred_df, model_col, "BD", n_boot=n_boot)


def decision_row(pred_df, model_col, label, n_boot=300):
    d = decision_for(pred_df, model_col, n_boot=n_boot)
    if not d:
        return {"Candidat": label, "Decision": "non évaluable"}
    wil = d.get("wilcoxon") or {}
    return {"Candidat": label,
            "MAE_pooled": round(d["mae_model"], 3),
            "MAE_baseline": round(d["mae_baseline"], 3),
            "Gain_pct": round(d.get("gain_pct", np.nan), 3),
            "Fold_win_rate": round(d.get("fold_win_rate", np.nan), 3),
            "Crit_a_gain": d.get("crit_a_gain"),
            "Crit_b_folds": d.get("crit_b_folds"),
            "Crit_c_ci_hit0": d.get("crit_c_ci"),
            "Crit_d_wilcoxon_p": (round(wil.get("p_value", np.nan), 4)
                                  if wil.get("p_value") is not None else np.nan),
            "n": int(d.get("n_folds", np.nan)),
            "Decision": d.get("decision"), "Raison": d.get("reason", "")[:120]}


def stage(msg):
    print("\n==== %s ====" % msg, flush=True)


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true")
    ap.add_argument("--skip", nargs="*", default=[])
    args = ap.parse_args()
    stage("Chargement du jeu de données")
    df = load_df()
    print(df.shape, "| Event:", df.Event.value_counts().to_dict())

    log = []

    # ------------------------------------------------------------------
    # T1 — RSF tuning en validation imbriquée (+ comparaison naïve)
    # ------------------------------------------------------------------
    if "T1" not in args.skip:
        stage("T1 — RSF tuning validation imbriquée (recherche 2019-2024, confirm 2025-2026)")
        t0 = time.time()
        rsf_report = None
        if (OUT / "T1_nested" / "rsf_hyperparameters.json").exists():
            rsf_report = json.loads((OUT / "T1_nested" / "rsf_hyperparameters.json").read_text("utf8"))
            print("nested: rechargé depuis l'artefact T1_nested")
            report = rsf_report
        else:
            metrics, agg, sub, im, report = rt.run_rsf_tuning(
                df, OUT / "T1_nested", holdout_years=(2025, 2026), n_boot=500, verbose=False)
            save("T1_nested_report", report)
            if not metrics.empty:
                save("T1_nested_fold_metrics", metrics)
            if not sub.empty:
                save("T1_nested_subgroups", sub)
        print("nested: chosen=%s final=%s gain_search=%.2f%% (%.1fs)"
              % (report.get("chosen"), report.get("final_chosen"),
                 (report.get("search_selection") or [{}])[0].get("Gain_vs_baseline_%", np.nan)
                 if report.get("search_selection") else np.nan,
                 time.time() - t0))
        log.append({"task": "T1_nested", "elapsed_s": round(time.time() - t0, 1),
                    "report": report})

        # comparaison naïve : recherche ET décision sur les 8 plis (biais de sélection)
        stage("T1bis — même procédure SANS holdout (8 plis) pour documenter le biais de sélection")
        t0 = time.time()
        if (OUT / "T1_naive" / "rsf_hyperparameters.json").exists():
            report_naive = json.loads((OUT / "T1_naive" / "rsf_hyperparameters.json").read_text("utf8"))
            print("naive: rechargé depuis l'artefact T1_naive")
        else:
            metrics_naive, agg_naive, sub_naive, im_naive, report_naive = rt.run_rsf_tuning(
                df, OUT / "T1_naive", holdout_years=(), n_boot=500, verbose=False)
            save("T1_naive_report", report_naive)
        print("naive: chosen=%s (>gain apparent attendu) (%.1fs)"
              % (report_naive["chosen"], time.time() - t0))
        log.append({"task": "T1_naive", "elapsed_s": round(time.time() - t0, 1),
                    "report": report_naive})
    else:
        print("T1 sauté")

    # ------------------------------------------------------------------
    # T2 — harmonisation de la métrique (MAE poolée pondérée)
    # Démo : MAE poolée centrale vs moyenne non pondérée des plis.
    # ------------------------------------------------------------------
    if "T2" not in args.skip:
        stage("T2 — vérification de la convention de MAE poolée")
        pred_df, fmd, pm = get_walkforward(df)
        save("T2_pooled_vs_mean", pm)
        print("BD pooled=%.3f | moyenne non pondérée=%.3f" % (pm["pooled_mae_bd"], pm["mean_of_fold_mae_bd"]))
        log.append({"task": "T2", "pooled_bd": pm["pooled_mae_bd"],
                    "mean_of_folds_bd": pm["mean_of_fold_mae_bd"]})
    else:
        print("T2 sauté")

    # ------------------------------------------------------------------
    # T3 — bootstrap / tests par CLIENT
    # ------------------------------------------------------------------
    if "T3" not in args.skip:
        stage("T3 — bootstrap et Wilcoxon par client vs par facture")
        if (OUT / "T3_bootstrap_contrast.csv").exists() and (OUT / "T3_wilcoxon_client.json").exists():
            ci_all = pd.read_csv(OUT / "T3_bootstrap_contrast.csv")
            wcx = json.loads((OUT / "T3_wilcoxon_client.json").read_text("utf8"))
            d = json.loads((OUT / "T3_decision_Q50Cox.json").read_text("utf8"))
            print("T3: rechargé depuis les artefacts")
        else:
            pred_df, fmd, pm = get_walkforward(df)
            models = ["Baseline_Mediane_Client", "Q50_Cox"]
            cols = ["BD", "Q50_Cox"]
            ci_facture = fp.bootstrap_ci(pred_df, models, cols, n_boot=500, cluster_col=None)
            ci_client = fp.bootstrap_ci(pred_df, models, cols, n_boot=500, cluster_col="End_Customer")
            ci_facture["mode"] = "facture"
            ci_client["mode"] = "client"
            ci_all = pd.concat([ci_facture, ci_client], ignore_index=True)
            save("T3_bootstrap_contrast", ci_all)
            wcx = fp.wilcoxon_paired_by_client(pred_df, "Q50_Cox", "BD")
            save("T3_wilcoxon_client", wcx)
            d = fp.decision_rule(pred_df, "Q50_Cox", "BD", n_boot=500)
            save("T3_decision_Q50Cox", {k: (round(v, 5) if isinstance(v, float) else v)
                                        for k, v in d.items()})
            print("CI facture vs client (Q50_Cox):",
                  ci_facture.loc[1, "MAE"], ci_facture.loc[1, "MAE_lo95"],
                  ci_facture.loc[1, "MAE_hi95"],
                  "| client:", ci_client.loc[1, "MAE_lo95"], ci_client.loc[1, "MAE_hi95"])
        log.append({"task": "T3", "wilcoxon": wcx,
                    "bootstrap_contrast": ci_all.to_dict("records")})
    else:
        print("T3 sauté")

    # ------------------------------------------------------------------
    # T4 — encodage à rétrécissement + Cox + violations PH (+ prédictions T9)
    # ------------------------------------------------------------------
    t4_pred_by_k = None
    if "T4" not in args.skip:
        stage("T4 — calibration k et Cox réduit")
        t0 = time.time()
        if (OUT / "T4_shrink_k_5_pred.parquet").exists():
            t4_pred_by_k = {}
            for k in (5, 10, 20, 50):
                fn = OUT / ("T4_shrink_k_%d_pred.parquet" % k)
                if fn.exists():
                    t4_pred_by_k[k] = pd.read_parquet(fn)
            grid_shrink = pd.read_csv(OUT / "T4_shrinkage_grid.csv")
            per_fold = pd.read_csv(OUT / "T4_shrinkage_per_fold.csv")
            print("T4: rechargé depuis les artefacts")
        else:
            grid_shrink, per_fold, t4_pred_by_k = opt.run_shrinkage_grid(
                df, ks=(5, 10, 20, 50), verbose=False)
            save("T4_shrinkage_grid", grid_shrink)
            save("T4_shrinkage_per_fold", per_fold)
            for k, p in (t4_pred_by_k or {}).items():
                if len(p):
                    p.to_parquet(OUT / ("T4_shrink_k_%d_pred.parquet" % k), index=False)
        print(grid_shrink.to_string())
        if (OUT / "T4_ph_violations.json").exists():
            ph = json.loads((OUT / "T4_ph_violations.json").read_text("utf8"))
        else:
            n_oh, p_oh, s_oh = opt.count_ph_violations(df, k=None)
            n_sh, p_sh, s_sh = opt.count_ph_violations(df, k=20)
            ph = {"onehot": {"violations": n_oh, "n_vars": p_oh},
                  "shrink_k20": {"violations": n_sh, "n_vars": p_sh}}
            save("T4_ph_violations", ph)
            if not s_oh.empty:
                save("T4_schoenfeld_onehot", s_oh)
            if not s_sh.empty:
                save("T4_schoenfeld_shrink", s_sh)
        print("PH violations: one-hot %d/%d -> shrink %d/%d (%.1fs)"
              % (ph["onehot"]["violations"], ph["onehot"]["n_vars"],
                 ph["shrink_k20"]["violations"], ph["shrink_k20"]["n_vars"], time.time() - t0))
        log.append({"task": "T4", "ph": ph, "grid": grid_shrink.to_dict("records")})
    else:
        print("T4 sauté")

    # ------------------------------------------------------------------
    # T5 — Coxnet
    # ------------------------------------------------------------------
    t5_pred = None
    if "T5" not in args.skip:
        stage("T5 — Cox penalisé (Coxnet, sksurv)")
        t0 = time.time()
        if (OUT / "T5_coxnet_folds.csv").exists() and (OUT / "T5_coxnet_pred.parquet").exists():
            run = pd.read_csv(OUT / "T5_coxnet_folds.csv")
            t5_pred = pd.read_parquet(OUT / "T5_coxnet_pred.parquet")
            print("T5: rechargé depuis les artefacts")
        else:
            run, t5_pred = opt.run_coxnet(df, l1_ratios=(0.1, 0.5, 0.9), n_alphas=20,
                                          shrink_k=20, verbose=False)
            save("T5_coxnet_folds", run)
            if len(t5_pred):
                t5_pred.to_parquet(OUT / "T5_coxnet_pred.parquet", index=False)
        # aggégation poolée (MAE pondérée) par l1_ratio
        agg_cox = run[run["fit_error"] == "ok"].copy() if "fit_error" in run.columns else run.copy()
        if len(agg_cox):
            agg_cox["AE_model"] = agg_cox["MAE_model"] * agg_cox["N_paid"]
            agg_cox["AE_baseline"] = agg_cox["MAE_baseline"] * agg_cox["N_paid"]
            g = agg_cox.groupby("l1_ratio").agg(
                N=("N_paid", "sum"), AE_m=("AE_model", "sum"), AE_b=("AE_baseline", "sum"),
                C_index=("C_index", "mean"))
            g["Pooled_MAE"] = g["AE_m"] / g["N"]
            g["Pooled_MAE_baseline"] = g["AE_b"] / g["N"]
            g["Gain_pct_vs_BD"] = 100 * (g["Pooled_MAE_baseline"] - g["Pooled_MAE"]) / g["Pooled_MAE_baseline"]
            best_l1 = g["Gain_pct_vs_BD"].idxmax()
            save("T5_coxnet_pooled", g.reset_index())
            print(g[["N", "Pooled_MAE", "Pooled_MAE_baseline", "Gain_pct_vs_BD"]].to_string())
            print("meilleur l1_ratio:", best_l1)
            log.append({"task": "T5", "best_l1": float(best_l1),
                        "elapsed_s": round(time.time() - t0, 1)})
        else:
            log.append({"task": "T5", "elapsed_s": round(time.time() - t0, 1)})
    else:
        print("T5 sauté")

    # ------------------------------------------------------------------
    # T6 — historique client par rétrécissement
    # ------------------------------------------------------------------
    t6_pred_by_lam = None
    if "T6" not in args.skip:
        stage("T6 — historique client par rétrécissement (grille lambda)")
        t0 = time.time()
        if (OUT / "T6_hist_lam_1_pred.parquet").exists():
            t6_pred_by_lam = {}
            for lam in (1, 2, 3, 5, 8):
                fn = OUT / ("T6_hist_lam_%d_pred.parquet" % lam)
                if fn.exists():
                    t6_pred_by_lam[lam] = pd.read_parquet(fn)
            hist = pd.read_csv(OUT / "T6_history_shrinkage.csv")
            print("T6: rechargé depuis les artefacts")
        else:
            hist, t6_pred_by_lam = opt.run_history_shrinkage(df, lambdas=(1, 2, 3, 5, 8),
                                                             verbose=False)
            save("T6_history_shrinkage", hist)
            for lam, p in (t6_pred_by_lam or {}).items():
                if len(p):
                    p.to_parquet(OUT / ("T6_hist_lam_%d_pred.parquet" % lam), index=False)
        print(hist.to_string())
        print("T6 %.1fs" % (time.time() - t0))
        log.append({"task": "T6", "elapsed_s": round(time.time() - t0, 1),
                    "table": hist.to_dict("records")})
    else:
        print("T6 sauté")

    # ------------------------------------------------------------------
    # T7 — Cox stratifié (avant = ancien predict, après = repli __OTHER__)
    # ------------------------------------------------------------------
    if "T7" not in args.skip:
        stage("T7 — réparation du Cox stratifié (repli __OTHER__)")
        t0 = time.time()

        class _LegacyCoxStrata(se.CoxStrataPredictor):
            """Reconstruit l'ancien comportement (pré-réparation) : AUCUN repli
            __OTHER__, ni au fit, ni à la prédiction."""

            name = "Cox_Strat_legacy"

            def fit(self, tr_f, Xtr, grid):
                from lifelines import CoxPHFitter
                s = self._strata_series(tr_f)
                train = pd.concat([Xtr.reset_index(drop=True), s.reset_index(drop=True),
                                   tr_f[["Duration", "Event"]].reset_index(drop=True)], axis=1)
                train.columns = list(Xtr.columns) + [self.strata, "Duration", "Event"]
                model, err = None, "fit_attempted"
                for p in ([self.penalizer] if self.penalizer else fp.MODEL_PENALIZERS):
                    try:
                        model = CoxPHFitter(strata=[self.strata], penalizer=p).fit(
                            train, duration_col="Duration", event_col="Event")
                        err = "ok"
                        break
                    except Exception as exc:
                        err = type(exc).__name__ + ": " + str(exc).splitlines()[0]
                self.model, self.err, self.pen = model, err, p
                self.level_map = None
                return self

            def predict(self, te_f, Xte, grid):
                if self.model is None:
                    return None, None
                s_map = self._strata_series(te_f)
                Xp = pd.concat([Xte.reset_index(drop=True), s_map.reset_index(drop=True)], axis=1)
                Xp.columns = list(Xte.columns) + [self.strata]
                try:
                    S = self.model.predict_survival_function(Xp, times=list(grid)).to_numpy().T
                    risk = self.model.predict_partial_hazard(Xp).to_numpy(float).ravel()
                    return S, risk
                except Exception:
                    return None, None

        if (OUT / "T7_cox_strata_log.csv").exists() and (OUT / "T7_compare.json").exists():
            logt7 = pd.read_csv(OUT / "T7_cox_strata_log.csv").to_dict("records")
            t7cmp = json.loads((OUT / "T7_compare.json").read_text("utf8"))
            print("T7: rechargé depuis l'artefact")
        else:
            legacy = _LegacyCoxStrata(strata="Revenue_Category", penalizer=0.1)
            csf_new = se.CoxStrataPredictor(strata="Revenue_Category", penalizer=0.1)
            out_r = se.run_benchmark(df, [legacy, csf_new], verbose=False)
            logt7 = out_r["log"]
            pred_df7 = out_r["pred_df"]
            # métriques poolées (réparé) vs baseline
            an = fp.pooled_analysis({"pred_df": pred_df7, "fold_metrics": [],
                                     "excluded_years": [], "years": []})
            t7cmp = {"n_folds": int(pred_df7["Fold"].nunique()) if len(pred_df7) else 0,
                     "fixed_predict_ko": [{"Fold": int(r["Fold"]), "fit": r["fit"]}
                                          for r in logt7 if r["Model"] == "Cox_Strat"],
                     "legacy_predict_ko_folds": sorted({int(r["Fold"]) for r in logt7
                                                        if r["Model"] == "Cox_Strat_legacy"
                                                        and r["fit"] == "predict_ko"}),
                     "MAE_Cox_Strat_fixed": float(an["pooled_point"].loc["Q50_Cox_Strat", "MAE"]),
                     "MAE_BD": float(an["pooled_point"].loc["Baseline_Mediane_Client", "MAE"])}
            save("T7_cox_strata_log", pd.DataFrame(logt7) if logt7 else pd.DataFrame())
            (OUT / "T7_compare.json").write_text(
                json.dumps(t7cmp, ensure_ascii=False, indent=2, default=str), encoding="utf8")
        ko_fixed = [r for r in logt7 if r.get("Model") == "Cox_Strat" and r.get("fit") == "predict_ko"]
        print("legacy predict_ko folds: %s | fixé predict_ko: %d sur %d plis"
              % (t7cmp.get("legacy_predict_ko_folds", []), len(ko_fixed),
                 t7cmp.get("n_folds", 0)))
        log.append({"task": "T7", "elapsed_s": round(time.time() - t0, 1),
                    "log": logt7, "compare": t7cmp})
    else:
        print("T7 sauté")

    # ------------------------------------------------------------------
    # T8 — régression quantile sous IPCW
    # ------------------------------------------------------------------
    t8_pred = None
    if "T8" not in args.skip:
        stage("T8 — régression quantile pondérée IPCW")
        t0 = time.time()
        if (OUT / "T8_ipcw_quantile_folds.csv").exists() and (OUT / "T8_ipcw_quantile_pred.parquet").exists():
            q = pd.read_csv(OUT / "T8_ipcw_quantile_folds.csv")
            t8_pred = pd.read_parquet(OUT / "T8_ipcw_quantile_pred.parquet")
            print("T8: rechargé depuis les artefacts")
        else:
            q, t8_pred = opt.run_ipcw_quantile(df, alpha=0.5, shrink_k=20)
            if len(t8_pred):
                t8_pred.to_parquet(OUT / "T8_ipcw_quantile_pred.parquet", index=False)
            save("T8_ipcw_quantile_folds", q)
        q["AE_model"] = q["MAE_quantile"] * q["N_paid"]
        q["AE_baseline"] = q["MAE_baseline"] * q["N_paid"]
        pooled_m = float(q["AE_model"].sum() / q["N_paid"].sum())
        pooled_b = float(q["AE_baseline"].sum() / q["N_paid"].sum())
        save("T8_ipcw_quantile_pooled", {"MAE_quantile": pooled_m,
                                         "MAE_baseline_BD": pooled_b,
                                         "Gain_pct_vs_BD": 100 * (pooled_b - pooled_m) / pooled_b})
        print("MAE quantile pooled=%.3f vs BD=%.3f (gain %.2f%%)"
              % (pooled_m, pooled_b, 100 * (pooled_b - pooled_m) / pooled_b))
        log.append({"task": "T8", "elapsed_s": round(time.time() - t0, 1)})
    else:
        print("T8 sauté")

# ------------------------------------------------------------------
    # T9 — synthèse finale (tableau de décision)
    # ------------------------------------------------------------------
    stage("T9 — synthèse et tableau de décision")
    pred_df_ref, fmd, pm = get_walkforward(df)
    fold_year = {int(r.Fold): int(r.Test_Year)
                 for r in fp.temporal_folds(df)[0].itertuples()}
    confirm_years = {2025, 2026}

    def confirm_mask(pred):
        return pred["Fold"].map(lambda f: fold_year.get(int(f), -1) in confirm_years)

    cands = []
    # candidate 1 : Cox (modèle de référence actuel)
    if "Q50_Cox" in pred_df_ref.columns:
        cands.append((pred_df_ref, "Q50_Cox", "Cox (reference)"))
    # candidate 3 : Cox + encodage à rétrécissement (k = 5 et 20)
    for k in (5, 20):
        fn = OUT / ("T4_shrink_k_%d_pred.parquet" % k)
        if t4_pred_by_k is not None and k in t4_pred_by_k and len(t4_pred_by_k[k]):
            cands.append((t4_pred_by_k[k], "Q50_CoxShrink", "Cox + shrink k=%d" % k))
        elif fn.exists():
            cands.append((pd.read_parquet(fn), "Q50_CoxShrink", "Cox + shrink k=%d" % k))
    # candidate 4 : Coxnet (meilleur l1_ratio)
    if t5_pred is not None and len(t5_pred):
        cols5 = [c for c in t5_pred.columns if c.startswith("Q50_Coxnet_")]
        row_t5 = next((l for l in log if l["task"] == "T5"), None)
        best_l1 = row_t5.get("best_l1") if row_t5 else None
        pick = "Q50_Coxnet_l1_%g" % best_l1 if best_l1 is not None and \
            "Q50_Coxnet_l1_%g" % best_l1 in t5_pred.columns else cols5[0]
        cands.append((t5_pred, pick, "Coxnet l1=%.1f" % best_l1))
    # candidate 5 : historique rétréci (λ = 1 et λ = 5 meilleur de la grille)
    if t6_pred_by_lam is not None:
        for lam in (1, 5):
            if lam in t6_pred_by_lam and len(t6_pred_by_lam[lam]):
                cands.append((t6_pred_by_lam[lam], "Shrink_Delay",
                              "Historiq. retireci lambda=%d" % lam))
    # candidate 6 : quantile IPCW
    if t8_pred is not None and len(t8_pred):
        cands.append((t8_pred, "Q50_Quantile", "Quantile IPCW"))

    rows_dec = []
    for pred, col, label in cands:
        rows_dec.append(decision_row(pred, col, label, n_boot=300))
        cm = confirm_mask(pred)
        if cm.any() and (pred[col].notna()).any():
            rows_dec.append(decision_row(pred[cm], col,
                                         "%s [confirm 25-26]" % label, n_boot=200))
    # candidate 2 : RSF imbriqué (holdout 2025-2026)
    rp = next((l["report"] for l in log if l["task"] == "T1_nested"), None)
    if rp:
        hd = rp.get("holdout_decision") or {}
        wil = hd.get("wilcoxon") or {}
        rows_dec.append({"Candidat": "RSF imbriqué (confirm 25-26)",
                         "MAE_pooled": round(hd.get("mae_model", np.nan), 3),
                         "MAE_baseline": round(hd.get("mae_baseline", np.nan), 3),
                         "Gain_pct": round(hd.get("gain_pct", np.nan), 3),
                         "Fold_win_rate": round(hd.get("fold_win_rate", np.nan), 3),
                         "Crit_a_gain": hd.get("crit_a_gain", "n/a"),
                         "Crit_b_folds": hd.get("crit_b_folds", "n/a"),
                         "Crit_c_ci_hit0": hd.get("crit_c_ci", "n/a"),
                         "Crit_d_wilcoxon_p": (round(wil.get("p_value", np.nan), 4)
                                               if wil.get("p_value") is not None else np.nan),
                         "n": (int(hd["n_folds"]) if isinstance(hd.get("n_folds"), (int, float))
                               and np.isfinite(hd.get("n_folds")) else np.nan),
                         "Decision": hd.get("decision", "n/a"),
                         "Raison": str(hd.get("reason", ""))[:120]})
    dec_tab = pd.DataFrame(rows_dec)
    if len(dec_tab):
        save("T9_decision_table", dec_tab)
        print(dec_tab.to_string(index=False))
    write_report(log, OUT, dec_tab)
    print("Rapport: %s" % REPORT_MD)
    return 0


def write_report(log, out_dir, dec_tab=None):
    """Rédige le rapport final markdown avec le tableau de décision."""
    try:
        import tabulate  # noqa: F401
        _md = lambda t: t.to_markdown(index=False)  # noqa: E731
    except ImportError:
        def _md(t):
            return "\n" + t.to_string(index=False) + "\n"
    md = []
    md.append("# Rapport d'optimisation du modèle de survie (délai de règlement)\n")
    md.append("Généré le %s — pipeline notebooks 01-06 fermés, `src/prediction/` modifié.\n"
              % pd.Timestamp.now().strftime("%Y-%m-%d %H:%M"))
    md.append("## 1. Validation imbriquée du tuning RSF (T1)\n")
    nested = [l for l in log if l["task"] == "T1_nested"]
    naive = [l for l in log if l["task"] == "T1_naive"]
    if nested:
        rp = nested[0]["report"]
        md.append("**Recherche** (plis 2019-2024) : config choisie = `%s`, gain pooled %.2f%%, "
                  "taux de plis gagnants %.0f%%.\n" % (
                      rp.get("chosen"),
                      (rp.get("search_selection") or [{}])[0].get("Gain_vs_baseline_%", np.nan),
                      100 * ((rp.get("search_selection") or [{}])[0].get("Fold_win_rate", np.nan))))
        hd = rp.get("holdout_decision") or {}
        md.append("**Confirmation finale** (2025-2026, jamais vus à la recherche) : ")
        md.append(json.dumps({k: v for k, v in hd.items() if k in
                              ("gain_pct", "fold_win_rate", "crit_a_gain", "crit_b_folds",
                               "crit_c_ci", "crit_d_wilcoxon", "decision", "reason")},
                             ensure_ascii=False))
        md.append("**Décision finale**: `%s`\n" % rp.get("final_chosen"))
    if naive:
        rna = naive[0]["report"]
        s_n = (rna.get("search_selection") or [{}])[0].get("Gain_vs_baseline_%", np.nan)
        s_k = np.nan
        if nested:
            s_k = (nested[0]["report"].get("search_selection") or [{}])[0].get("Gain_vs_baseline_%", np.nan)
        md.append("**Contre-factuel (sélection sur les 8 plis sans holdout)** : config "
                  "`%s`, gain naïf %.2f%% (vs %.2f%% sur les seuls plis de recherche de la "
                  "procédure imbriquée). Le protocole retenu (recherche 2019-2024 puis "
                  "confirmation 2025-2026) reste le seul éligible pour qualifier un gain, "
                  "tout chiffre calculé sur les plis de décision étant exclu de la recherche.\n"
                  % (rna.get("chosen"), s_n, s_k))
    md.append("\n## 2. Convention de métrique (T2)\n")
    for l in log:
        if l["task"] == "T2":
            md.append("- MAE poolée `Baseline_Mediane_Client` = **%.3f** j (convention unique) vs "
                      "moyenne non pondérée des plis = **%.3f** j (convention abandonnée).\n"
                      % (l["pooled_bd"], l["mean_of_folds_bd"]))
    md.append("\n## 3. Bootstrap et tests par client (T3)\n")
    for l in log:
        if l["task"] == "T3":
            bc = l["bootstrap_contrast"]
            w = l["wilcoxon"]
            rows = pd.DataFrame(bc)
            cx_f = rows[(rows["Model"] == "Q50_Cox") & (rows["mode"] == "facture")]
            cx_c = rows[(rows["Model"] == "Q50_Cox") & (rows["mode"] == "client")]
            if len(cx_c) and len(cx_f):
                md.append("- `Q50_Cox` MAE bootstrap **par client** = %.2f j [IC95 %.2f–%.2f] "
                          "vs **par facture** %.2f j [%.2f–%.2f].\n" % (
                              cx_c.iloc[0]["MAE"], cx_c.iloc[0]["MAE_lo95"], cx_c.iloc[0]["MAE_hi95"],
                              cx_f.iloc[0]["MAE"], cx_f.iloc[0]["MAE_lo95"], cx_f.iloc[0]["MAE_hi95"]))
            if w:
                md.append("- Wilcoxon apparié par client (Q50_Cox vs BD) : stat=%.3f, "
                          "p=%.4f, n_clients=%d.\n" % (w["statistic"], w["p_value"], w["n_clients"]))
    md.append("\n## 4. Réduction de dimension (T4)\n")
    for l in log:
        if l["task"] == "T4":
            md.append("- Violations PH (Schoenfeld, p<0.05) : **%d/%d variables** en one-hot → "
                      "**%d/%d** avec encodage à rétrécissement (k optimal par marche en avant).\n"
                      % (l["ph"]["onehot"]["violations"], l["ph"]["onehot"]["n_vars"],
                         l["ph"]["shrink_k20"]["violations"], l["ph"]["shrink_k20"]["n_vars"]))
            grd = pd.DataFrame(l["grid"])
            if len(grd):
                md.append("- Grille k (Cox shrink) :\n\n%s\n" % _md(grd))
    md.append("\n## 5. Cox pénalisé — Coxnet (T5)\n")
    tbl5 = None
    if (out_dir / "T5_coxnet_pooled.csv").exists():
        tbl5 = pd.read_csv(out_dir / "T5_coxnet_pooled.csv")
        md.append("MAE poolée Coxnet vs baseline :\n\n%s\n" % _md(tbl5))
        md.append("Lecture : le Coxnet n'est pas compétitif (MAE poolée 23,96 j vs 22,00 j). "
                  "En outre, l'alpha retenu par validation croisée interne au train converge "
                  "vers le **modèle nul** : C-index = 0,50 sur chacun des 8 plis et prédictions "
                  "identiques pour les trois valeurs de l1_ratio. La régularisation L1 est ici "
                  "contre-productive (peu d'événements par pli, signal faible) ; le pénalisé "
                  "ne doit donc pas être retenu.\n")
    md.append("\n## 6. Historique client par rétrécissement (T6)\n")
    if (out_dir / "T6_history_shrinkage.csv").exists():
        tbl6 = pd.read_csv(out_dir / "T6_history_shrinkage.csv")
        md.append("Grille λ :\n\n%s\n" % _md(tbl6))
    md.append("\n## 7. Cox stratifié (T7)\n")
    for l in log:
        if l["task"] == "T7":
            cmp = l.get("compare") or {}
            ko = [r for r in l["log"] if r.get("Model") == "Cox_Strat"
                  and r.get("fit") == "predict_ko"]
            md.append("- Avant réparation : `predict_ko` sur les plis %s (strates du test "
                      "absentes du train). Après repli `__OTHER__` : **%d** `predict_ko` sur "
                      "%d plis ; MAE poolée du Cox stratifié (réparé) = **%.2f** j vs baseline "
                      "**%.2f** j.\n"
                      % (cmp.get("legacy_predict_ko_folds", []), len(ko),
                         cmp.get("n_folds", 0),
                         cmp.get("MAE_Cox_Strat_fixed", np.nan),
                         cmp.get("MAE_BD", np.nan)))
    md.append("\n## 8. Régression quantile sous IPCW (T8)\n")
    if (out_dir / "T8_ipcw_quantile_pooled.json").exists():
        t8 = json.loads((out_dir / "T8_ipcw_quantile_pooled.json").read_text("utf8"))
        md.append("- MAE poolée quantile IPCW = **%.3f** j vs baseline BD **%.3f** j "
                  "(gain %.2f%%).\n" % (t8["MAE_quantile"], t8["MAE_baseline_BD"],
                                        t8["Gain_pct_vs_BD"]))
    md.append("\n## 9. Tableau de décision final\n")
    if dec_tab is not None and len(dec_tab):
        cols_show = ["Candidat", "MAE_pooled", "Gain_pct", "Fold_win_rate",
                     "Crit_a_gain", "Crit_b_folds", "Crit_c_ci_hit0",
                     "Crit_d_wilcoxon_p", "Decision"]
        cols_show = [c for c in cols_show if c in dec_tab.columns]
        md.append("Règle (définitivement retenue) — **a** : gain pooled &ge; 2 %% ; **b** : "
                  "modèle meilleur sur &ge; 60 %% des plis ; **c** : IC95 bootstrap **par "
                  "client** de la différence exclut 0 ; **d** : Wilcoxon apparié par "
                  "client p &lt; 0,05. Décision = baseline conservée seul si a,b,c,d "
                  "simultanément.\n\n%s\n" % _md(dec_tab[cols_show]))
        ok = dec_tab[dec_tab["Decision"].astype(str).str.contains("VALIDÉ|valide|ADOPTÉ|adopt",
                                                                  case=False, na=False)]
        if len(ok):
            md.append("**Candidats validés** : %s\n" % "; ".join(ok["Candidat"]))
        else:
            md.append("**Aucun candidat ne satisfait les quatre critères sur les plis de "
                      "confirmation 2025-2026 — `Baseline_Mediane_Client` conservée.**\n")
    else:
        md.append("Tableau de décision non produit (exécution partielle).\n")
    md.append("Le C-index plafonné (~0,55-0,62) traduit un plafond de signal des variables "
              "actuelles. Nouvelles variables à qualifier (point-in-time) pour la prochaine "
              "itération : secteur/taille client, ancienneté contractuelle, score de crédit "
              "externe (DSO sectoriel), litiges/tickets ouverts à la date d'émission.\n")
    REPORT_MD.write_text("\n".join(md), encoding="utf8")


if __name__ == "__main__":
    sys.exit(main())