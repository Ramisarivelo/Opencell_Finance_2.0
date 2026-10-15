"""Expérimentations d'optimisation du pipeline de survie — cahier des charges
`PROMPT_OPTIMISATION_MODELE.md` / `ANALYSE_OPTIMISATION_MODELE_SURVIE.md`.

Tâches couvertes par ce module (le reste réside dans `rsf_tuning.py`,
`final_pipeline.py` et `survival_experiments.py`) :

- T4 : encodage à rétrécissement (shrinkage / empirical Bayes) des variables
  catégorielles à forte cardinalité (Project, Billable_Customer,
  Revenue_Subcategory) + réévaluation du Cox + re-comptage des violations PH.
- T5 : Cox pénalisé (Coxnet, scikit-survival) à l1_ratio ∈ {0.1, 0.5, 0.9},
  20 alphas, sélection de l'alpha par CV interne au train (aucune fuite).
- T6 : estimateur d'historique client par rétrécissement (remplacement du
  seuil dur à 3 paiements) : grille λ ∈ {1, 2, 3, 5, 8}.
- T7 : réparation du Cox stratifié (repli __OTHER__ par strate) — l'implémen-
  tation corrigée vit dans `survival_experiments.CoxStrataPredictor` ; ce
  module fournit le driver de comparaison avant/après.
- T8 : régression quantile pondérée par IPCW (GradientBoostingRegressor).

Toutes les fonctions sont strictement point-in-time : chaque statistique est
apprise sur le train du pli uniquement, le test n'est jamais recensé à nouveau
et n'intervient dans aucun choix de configuration.
"""
from __future__ import annotations

import json
import time
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
from lifelines import KaplanMeierFitter
from lifelines.utils import concordance_index

from . import final_pipeline as fp

PH_THRESHOLD = 0.05

SHRINK_COLS = ["Project", "Billable_Customer", "Revenue_Subcategory"]
CAT_REST = ["Payment_Terms", "Revenue_Category", "Source", "Sales_Status",
            "Deal_Status", "Invoice_Month", "Invoice_Quarter", "Client_Type"]


# --------------------------------------------------------------------------
# Préparation de pli (baselines + grille) — même logique que fp.run_walkforward
# --------------------------------------------------------------------------
def prepare_fold(df, fd):
    fy = int(fd.Fold)
    tr_end = pd.Timestamp(str(fd.Train_End))
    te_end = pd.Timestamp(str(fd.Test_End))
    tr = fp.apply_closing(df[df.Invoice_Date <= tr_end], tr_end)
    te = df[(df.Invoice_Date > tr_end) & (df.Invoice_Date <= te_end)].copy()
    comb = pd.concat([tr, te])
    feat = fp.add_customer_history_pit(comb)
    tr_f = tr.copy(); tr_f[feat.columns] = feat.loc[tr.index]
    te_f = te.copy(); te_f[feat.columns] = feat.loc[te.index]
    tr_f = fp.enrich_features(tr_f); te_f = fp.enrich_features(te_f)

    train_paid = tr_f.loc[tr_f.Event.eq(1), "Duration"].astype(float)
    gmean = float(train_paid.mean()) if len(train_paid) else 0.0
    gmed = float(train_paid.median()) if len(train_paid) else 0.0
    te_f["BG"] = gmed
    te_f["BM"] = np.where(te_f.Hist_Paid_Count > 0, te_f.Hist_Delay_Mean, gmean)
    te_f["BD"] = np.where(te_f.Hist_Paid_Count >= fp.MEDIAN_MIN_HISTORY,
                          te_f.Hist_Delay_Median,
                          np.where(te_f.Hist_Paid_Count >= 1, te_f.Hist_Delay_Mean, gmed))
    grid = fp.survival_grid(tr_f, te_f)
    return fy, tr_f, te_f, gmed, gmean, grid


# --------------------------------------------------------------------------
# T4 — encodage à rétrécissement (point-in-time)
# --------------------------------------------------------------------------
def fit_shrinkage_encoding(train, cols, k, target="Duration", event="Event"):
    """Calcule l'encodage à rétrécissement de variables catégorielles sur le train.

    Encoded_cat = (n_cat * mean_cat + k * mean_global) / (n_cat + k)
    avec n_cat = nb de factures PA semblées payées de la modalité, mean_cat =
    délai moyen (Duration) de la modalité sur le train (payées uniquement),
    mean_global = délai moyen global du train (payées uniquement), k = lissage.

    Retourne {"mean_global": float, "col": {"modalité": (n_cat, encoded)}}.
    """
    paid = train[train[event] == 1][[target] + cols].copy()
    g = pd.to_numeric(paid[target], errors="coerce")
    mean_global = float(g.mean()) if len(g) else 0.0
    enc = {}
    for c in cols:
        vals = paid[[c, target]].copy()
        vals[c] = vals[c].astype("string").fillna("__MISSING__")
        gv = pd.to_numeric(vals[target], errors="coerce")
        grp = vals.assign(_y=gv).groupby(c)["_y"].agg(["count", "mean"])
        d = {}
        for v, r in grp.iterrows():
            n_cat = float(r["count"])
            mean_cat = float(r["mean"]) if np.isfinite(r["mean"]) else mean_global
            d[str(v)] = (n_cat, float((n_cat * mean_cat + k * mean_global) / (n_cat + k)))
        enc[c] = d
    return {"mean_global": mean_global, "k": float(k), "cols": enc}


def apply_shrinkage_encoding(frame, cols, encoding):
    """Applique l'encodage appris sur le train : 1 colonne numérique par
    variable ; modalités non vues au train OU manquantes -> mean_global."""
    out = pd.DataFrame(index=frame.index)
    mg = float(encoding["mean_global"])
    for c in cols:
        s = frame[c].astype("string").fillna("__MISSING__")
        encd = encoding["cols"].get(c, {})
        def _map(v):
            r = encd.get(str(v))
            return r[1] if r is not None else mg
        out[c + "_shrink"] = s.map(_map).astype(float)
        out[c + "_shrink_cnt"] = s.map(lambda v: encd.get(str(v), (0, 0))[0]).astype(float)
    return out


def base_design(tr_f, te_f):
    """Design matrice standard (one-hot) — référence Cox non réduit."""
    pre = fp.build_preprocessor(tr_f)
    Xtr = fp.apply_preprocessor(tr_f, pre)
    const = [c for c in Xtr if Xtr[c].nunique() <= 1]
    Xtr = Xtr.drop(columns=const)
    Xte = fp.apply_preprocessor(te_f, pre).reindex(columns=Xtr.columns, fill_value=0.0)
    return Xtr, Xte, list(Xtr.columns)


def shrink_design(tr_f, te_f, k, shrink_cols=SHRINK_COLS):
    """Design matrice avec encodage à rétrécissement pour les cols données et
    one-hot pour le reste des catégorielles — appris sur le train uniquement."""
    # colonnes numériques standard
    num_cols = [c for c in fp.NUMERIC_FEATURES if c in tr_f.columns]
    Xtr_num = pd.DataFrame(index=tr_f.index)
    Xte_num = pd.DataFrame(index=te_f.index)
    for c in num_cols:
        x_tr = pd.to_numeric(tr_f[c], errors="coerce")
        med = float(x_tr.median()) if np.isfinite(x_tr.median()) else 0.0
        xx_tr = x_tr.fillna(med)
        sd = float(xx_tr.std()) or 1.0
        Xtr_num[c] = (xx_tr - float(xx_tr.mean())) / sd
        Xte_num[c] = (pd.to_numeric(te_f[c], errors="coerce").fillna(med).astype(float) - float(xx_tr.mean())) / sd

    # encodage à rétrécissement
    enc = fit_shrinkage_encoding(tr_f, shrink_cols, k)
    Tr_enc = apply_shrinkage_encoding(tr_f, shrink_cols, enc)
    Te_enc = apply_shrinkage_encoding(te_f, shrink_cols, enc)

    # one-hot du reste des catégorielles (levels du train)
    cat_rest = [c for c in CAT_REST if c in tr_f.columns and c not in shrink_cols]
    def _oh(frame, levels):
        out_d = pd.DataFrame(index=frame.index)
        for c in cat_rest:
            s = frame[c].astype("string").fillna("__MISSING__")
            s = s.where(s.isin(levels[c]), "__OTHER__")
            d = pd.get_dummies(s, prefix=c, dtype=float)
            for lv in levels[c]:
                col = f"{c}_{lv}"
                out_d[col] = d[col] if col in d.columns else 0.0
        return out_d
    levels = {}
    for c in cat_rest:
        s = tr_f[c].astype("string").fillna("__MISSING__")
        vc = s.value_counts()
        lv = [v for v in vc.index if vc[v] >= fp.RARE_CATEGORY_MIN_COUNT and v != "__OTHER__"]
        levels[c] = sorted(set(lv) | {"__MISSING__", "__OTHER__"})
    Tr_cat = _oh(tr_f, levels)
    Te_cat = _oh(te_f, levels)

    Xtr = pd.concat([Xtr_num, Tr_enc, Tr_cat], axis=1)
    Xte = pd.concat([Xte_num, Te_enc, Te_cat], axis=1)
    const = [c for c in Xtr if Xtr[c].nunique() <= 1]
    Xtr = Xtr.drop(columns=const)
    Xte = Xte.reindex(columns=Xtr.columns, fill_value=0.0)
    return Xtr, Xte, list(Xtr.columns), enc


def run_shrinkage_grid(df, ks=(5, 10, 20, 50), max_folds=None, verbose=True):
    """Calibre k ∈ {5,10,20,50} par marche en avant sur la MAE poolée du Cox
    entraîné avec l'encodage à rétrécissement (T4).

    Retourne (grid_df, per_fold_df, pred_by_k) où pred_by_k[k] est le DataFrame
    poolé (plis test payés) contenant Duration/Event/BD/Q50_k/End_Customer/
    Fold/Hist_Paid_Count — prêt pour `fp.decision_rule`.
    """
    folds, excluded, years = fp.temporal_folds(df)
    if max_folds is not None:
        folds = folds.head(max_folds)
    rows = []
    per_fold = []
    pred_by_k = {}
    for k in ks:
        q50_list, dur_list, bd_list = [], [], []
        pred_rows = []
        for fd in folds.itertuples():
            fy, tr_f, te_f, gmed, gmean, grid = prepare_fold(df, fd)
            Xtr, Xte, cols, enc = shrink_design(tr_f, te_f, k)
            cph, err, pen = fp.fit_cox(Xtr, tr_f)
            paid = te_f[te_f.Event.eq(1)]
            if cph is None or len(paid) == 0:
                continue
            try:
                S = fp.cox_survival_matrix(cph, Xte, grid)
                dout, probs = fp.dist_to_outputs(S, grid)
                q50 = np.asarray(dout["q50"], dtype=float)
            except Exception:
                continue
            pos = np.flatnonzero(te_f.Event.to_numpy(int) == 1)
            q50_p = q50[pos]
            dur_p = paid.Duration.to_numpy(float)
            bd_p = paid.BD.to_numpy(float)
            ok = np.isfinite(q50_p)
            mae_m = float(np.abs(q50_p[ok] - dur_p[ok]).mean()) if ok.any() else np.nan
            mae_b = float(np.abs(bd_p - dur_p).mean())
            per_fold.append({"Fold": int(fy), "k": k, "MAE_model": mae_m,
                             "MAE_baseline": mae_b, "N_paid": int(ok.sum()),
                             "N_nan_q50": int((~ok).sum())})
            q50_list.append(q50_p); dur_list.append(dur_p); bd_list.append(bd_p)
            pred_rows.append(pd.DataFrame({
                "Fold": int(fy), "Duration": dur_p,
                "Event": np.ones(len(dur_p), dtype=int),
                "BD": bd_p, "Q50_CoxShrink": q50_p,
                "End_Customer": paid.End_Customer.astype("string").to_numpy(),
                "Hist_Paid_Count": paid.Hist_Paid_Count.fillna(0).astype(int).to_numpy()}))
        pred_by_k[k] = pd.concat(pred_rows, ignore_index=True) if pred_rows else pd.DataFrame()
        if q50_list:
            all_q = np.concatenate(q50_list)
            all_d = np.concatenate(dur_list)
            all_b = np.concatenate(bd_list)
            mae_m, _ = fp.pooled_mae(all_d, all_q)   # masque les q50 non finis
            mae_b, _ = fp.pooled_mae(all_d, all_b)
            rows.append({"k": k, "MAE_Cox_shrink": round(float(mae_m), 4),
                         "MAE_baseline_BD": round(float(mae_b), 4),
                         "Gain_pct_vs_BD": round(100 * (mae_b - mae_m) / mae_b, 3)})
    return pd.DataFrame(rows), pd.DataFrame(per_fold), pred_by_k


def count_ph_violations(df, k=None, shrink_cols=SHRINK_COLS):
    """Compte les violations PH (Schoenfeld, p<0.05) du Cox sur TOUT le
    périmètre recensé à la clôture : one-hot (k=None) ou encodage à
    rétrécissement (k donne). Retourne (n_violations, n_vars, df_tests)."""
    from .survival_experiments import schoenfeld_tests
    cutoff = pd.to_datetime(df["Data_Cutoff_Date"]).max()
    closed = fp.apply_closing(df, cutoff)
    feat = fp.add_customer_history_pit(closed)
    cf = closed.copy(); cf[feat.columns] = feat.loc[closed.index]
    cf = fp.enrich_features(cf)
    if k is None:
        X = fp.apply_preprocessor(cf, fp.build_preprocessor(cf))
        const = [c for c in X if X[c].nunique() <= 1]
        X = X.drop(columns=const)
    else:
        X, _, _, _ = shrink_design(cf, cf, k, shrink_cols)
    cph, err, pen = fp.fit_cox(X, cf)
    if cph is None:
        return np.nan, np.nan, pd.DataFrame()
    fit = pd.concat([X.reset_index(drop=True),
                     cf[["Duration", "Event"]].reset_index(drop=True)], axis=1)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        sdf = schoenfeld_tests(cph, fit, PH_THRESHOLD)
    n_v = int((sdf["Violation_PH"]).sum()) if len(sdf) else 0
    return n_v, len(X.columns), sdf


# --------------------------------------------------------------------------
# T5 — Cox pénalisé (Coxnet)
# --------------------------------------------------------------------------
def _select_alpha_coxnet(model, Xtr, ytime, yev, n_splits=3, seed=fp.SEED):
    """Sélectionne l'index d'alpha par CV stratifiée sur les événements, à
    l'intérieur du TRAIN uniquement (aucune utilisation du test)."""
    try:
        from sklearn.model_selection import StratifiedKFold
    except ImportError:
        StratifiedKFold = None
    alphas = np.asarray(model.alphas_)
    n_al = len(alphas)
    if n_al <= 1:
        return 0, np.ones(n_al) * np.nan
    scores = np.zeros(n_al)
    if StratifiedKFold is None or n_splits < 2:
        for j in range(n_al):
            try:
                risk = model.predict(Xtr, alpha=float(alphas[j]))
                scores[j] = float(concordance_index(ytime, -risk, yev))
            except Exception:
                scores[j] = np.nan
        if not np.any(np.isfinite(scores)):
            return 0, scores
        return int(np.nanargmax(scores)), scores
    kf = StratifiedKFold(n_splits=n_splits, shuffle=True, random_state=seed)
    from sksurv.util import Surv
    for train_idx, val_idx in kf.split(Xtr, yev):
        Xa, Xv = Xtr[train_idx], Xtr[val_idx]
        ya_time, ya_ev = ytime[train_idx], yev[train_idx]
        try:
            sub = model.__class__(n_alphas=n_al, l1_ratio=model.l1_ratio,
                                  alpha_min_ratio="auto", fit_baseline_model=True,
                                  max_iter=model.max_iter)
            sub.fit(Xa, Surv.from_arrays(ya_ev.astype(bool), ya_time))
            risk = sub.predict(Xv, alpha=alphas)  # (n_val, n_al)
        except Exception:
            continue
        if risk is None or risk.ndim < 2:
            continue
        for j in range(min(n_al, risk.shape[1])):
            try:
                s = float(concordance_index(ytime[val_idx], -risk[:, j], yev[val_idx]))
                scores[j] += s
            except Exception:
                pass
    scores = scores / max(1, int(kf.get_n_splits()))
    return int(np.nanargmax(scores)), scores


def run_coxnet(df, l1_ratios=(0.1, 0.5, 0.9), n_alphas=20, shrink_k=20,
               max_folds=None, verbose=True):
    """Coxnet sur chaque pli, feature PIT (option : encodage à rétrécissement),
    sélection d'alpha par CV interne au train.

    Retourne (fold_rows_df, pred_df) : pred_df regroupe les lignes test payées
    de tous les plis (Fold, Duration, Event, BD, Q50_Coxnet_l1, End_Customer,
    Hist_Paid_Count) pour alimenter `fp.decision_rule`.
    """
    try:
        from sksurv.linear_model import CoxnetSurvivalAnalysis
        from sksurv.util import Surv
    except Exception as e:
        return pd.DataFrame([{"error": "sksurv indisponible: %s" % e}]), pd.DataFrame()
    folds, excluded, years = fp.temporal_folds(df)
    if max_folds is not None:
        folds = folds.head(max_folds)
    fold_rows = []
    pred_rows = []
    for fd in folds.itertuples():
        fy, tr_f, te_f, gmed, gmean, grid = prepare_fold(df, fd)
        if shrink_k is None:
            Xtr, Xte, cols, enc = base_design(tr_f, te_f)
        else:
            Xtr, Xte, cols, enc = shrink_design(tr_f, te_f, shrink_k)
        Xtr_n = Xtr.to_numpy(float)
        Xte_n = Xte.to_numpy(float)
        ytime = tr_f.Duration.to_numpy(float)
        yev = tr_f.Event.astype(int).to_numpy()
        paid = te_f[te_f.Event.eq(1)]
        pos_paid = np.flatnonzero(te_f.Event.to_numpy(int) == 1)
        if len(paid) == 0:
            continue
        for l1 in l1_ratios:
            try:
                m = CoxnetSurvivalAnalysis(l1_ratio=l1, n_alphas=n_alphas,
                                           alpha_min_ratio="auto",
                                           fit_baseline_model=True, verbose=False)
                m.fit(Xtr_n, Surv.from_arrays(yev.astype(bool), ytime))
                idx_best, scores = _select_alpha_coxnet(m, Xtr_n, ytime, yev)
                sel_alpha = float(np.asarray(m.alphas_)[idx_best])
                Sraw = m.predict_survival_function(Xte_n, alpha=sel_alpha,
                                                   return_array=True)
                S = _sf_to_matrix(Sraw, np.asarray(m.unique_times_, dtype=float), grid)
                dout, probs = fp.dist_to_outputs(S, grid)
                q50 = np.asarray(dout["q50"], dtype=float)
                risk = np.asarray(m.predict(Xte_n, alpha=sel_alpha), dtype=float).ravel()
            except Exception as exc:
                fold_rows.append({"Fold": int(fy), "l1_ratio": l1,
                                  "fit_error": "%s: %s"
                                  % (type(exc).__name__, str(exc)[:200])})
                continue
            q50_p = q50[pos_paid]
            dur_p = paid.Duration.to_numpy(float)
            bd_p = paid.BD.to_numpy(float)
            mae_m, n_m = fp.pooled_mae(dur_p, q50_p)
            mae_b, n_b = fp.pooled_mae(dur_p, bd_p)
            cidx = fp.safe_cindex(te_f.Duration.to_numpy(float),
                                  te_f.Event.to_numpy(int), risk)
            fold_rows.append({"Fold": int(fy), "Test_Year": int(fd.Test_Year),
                              "l1_ratio": l1, "alpha": sel_alpha,
                              "MAE_model": mae_m, "MAE_baseline": mae_b,
                              "N_paid": n_m, "C_index": cidx,
                              "fit_error": "ok"})
            pred_rows.append(pd.DataFrame({
                "Fold": int(fy), "Duration": dur_p,
                "Event": np.ones(len(dur_p), dtype=int),
                "BD": bd_p,
                "Q50_Coxnet_l1_%g" % l1: q50_p,
                "End_Customer": paid.End_Customer.astype("string").to_numpy(),
                "Hist_Paid_Count": paid.Hist_Paid_Count.fillna(0).astype(int).to_numpy()}))
            if verbose:
                print("fold %d (%d) l1=%.1f MAE Coxnet %.2f vs BD %.2f"
                      % (fy, int(fd.Test_Year), l1, mae_m, mae_b))
    pred_df = pd.concat(pred_rows, ignore_index=True) if pred_rows else pd.DataFrame()
    return pd.DataFrame(fold_rows), pred_df


def _sf_to_matrix(sf_array, unique_times, grid):
    """Convertit un tableau (n, n_temps) de courbes de survie sksurv en
    matrice (n, len(grid)) échantillonnée sur la grille commune."""
    if sf_array is None or len(sf_array) == 0:
        return None
    raw = np.atleast_2d(np.asarray(sf_array, dtype=float))
    ut = np.asarray(unique_times, dtype=float)
    if len(ut) == 0:
        return raw
    idx = np.clip(np.searchsorted(ut, grid, side="right") - 1, 0, len(ut) - 1)
    S = raw[:, idx]
    S[:, grid < ut[0]] = 1.0
    return S


# --------------------------------------------------------------------------
# T6 — historique client par rétrécissement (remplace le seuil dur à 3)
# --------------------------------------------------------------------------
def segment_median(train, te_keys, key_cols=("Revenue_Category", "Payment_Terms")):
    """Médiane des durées payées par segment Revenue_Category × Payment_Terms
    (repli sur médiane globale si < 5 payées). Encode les clés de `te_keys`."""
    paid = train[train.Event.eq(1)].copy()
    seg = paid.assign(_seg=paid[key_cols[0]].astype("string").fillna("__MISSING__") + "||" +
                      paid[key_cols[1]].astype("string").fillna("__MISSING__"))
    stats = seg.groupby("_seg")["Duration"].agg(["count", "median"])
    gmed_seg = float(paid.Duration.median())
    med_map = {}
    for s, r in stats.iterrows():
        med_map[s] = float(r["median"]) if r["count"] >= 5 and np.isfinite(r["median"]) else gmed_seg
    out = []
    for _, row in te_keys.iterrows():
        s = str(row.get(key_cols[0]))
        t = str(row.get(key_cols[1]))
        out.append(med_map.get("__MISSING__" if s == "nan" or pd.isna(row.get(key_cols[0]))
                               else s + "||" + ("__MISSING__" if t == "nan" or pd.isna(row.get(key_cols[1])) else t),
                              gmed_seg))
    return np.asarray(out, float)


def shrinkage_client_delay(tr_f, te_f, lam):
    """Delay_estime = (n_client * mediane_client + λ * mediane_segment) / (n_client + λ).

    n_client = Hist_Paid_Count, mediane_client = Hist_Delay_Median (repli
    Hist_Delay_Mean si médiane manquante), mediane_segment = médiane du segment
    Revenue_Category × Payment_Terms sur le train (payées). Les nouveaux
    clients (n=0) reçoivent la médiane du segment (au lieu de la médiane
    globale du seuil dur actuel).
    """
    seg = segment_median(tr_f, te_f[["Revenue_Category", "Payment_Terms"]])
    n = pd.to_numeric(te_f["Hist_Paid_Count"], errors="coerce").fillna(0).to_numpy(float)
    med_c = pd.to_numeric(te_f["Hist_Delay_Median"], errors="coerce").fillna(
        pd.to_numeric(te_f["Hist_Delay_Mean"], errors="coerce")).to_numpy(float)
    lam = float(lam)
    denom = n + lam
    est = np.where(np.isfinite(med_c),
                   (n * med_c + lam * seg) / denom,
                   seg)
    return est


def run_history_shrinkage(df, lambdas=(1, 2, 3, 5, 8), max_folds=None,
                          verbose=True):
    """Calibre λ par marche en avant ; compare shrinkage à la baseline BD
    (l'actuel Hyb médiane>=3) et surtout au sous-groupe 1-3 paiements.

    Retourne (table_df, pred_by_lam) : pred_by_lam[λ] regroupe les lignes test
    payées (Fold, Duration, Event, BD, Shrink_Delay, End_Customer,
    Hist_Paid_Count) pour alimenter `fp.decision_rule`.
    """
    folds, excluded, years = fp.temporal_folds(df)
    if max_folds is not None:
        folds = folds.head(max_folds)
    row_list = []
    pred_by_lam = {}
    for lam in lambdas:
        pool_m, pool_b = [], []
        sub_ae = {g: {"s": [], "b": []} for g in
                  ["faible (1-3 paiements)", "moyen (4-10 paiements)", "suffisant (11+ paiements)"]}
        pred_rows = []
        for fd in folds.itertuples():
            fy, tr_f, te_f, gmed, gmean, grid = prepare_fold(df, fd)
            paid = te_f[te_f.Event.eq(1)]
            if len(paid) == 0:
                continue
            est = shrinkage_client_delay(tr_f, te_f, lam)
            pos = np.flatnonzero(te_f.Event.to_numpy(int) == 1)
            est_p = est[pos]
            bd_p = paid.BD.to_numpy(float)
            dur_p = paid.Duration.to_numpy(float)
            pool_m.append(np.abs(est_p - dur_p))
            pool_b.append(np.abs(bd_p - dur_p))
            hc = paid.Hist_Paid_Count.fillna(0).astype(int)
            for lo, hi, name in [(1, 3, "faible (1-3 paiements)"),
                                 (4, 10, "moyen (4-10 paiements)"),
                                 (11, None, "suffisant (11+ paiements)")]:
                m = hc >= lo if hi is None else ((hc >= lo) & (hc <= hi))
                if m.any():
                    mv = m.to_numpy()
                    sub_ae[name]["s"].append(np.abs(est_p[mv] - dur_p[mv]))
                    sub_ae[name]["b"].append(np.abs(bd_p[mv] - dur_p[mv]))
            pred_rows.append(pd.DataFrame({
                "Fold": int(fy), "Duration": dur_p,
                "Event": np.ones(len(dur_p), dtype=int),
                "BD": bd_p, "Shrink_Delay": est_p,
                "End_Customer": paid.End_Customer.astype("string").to_numpy(),
                "Hist_Paid_Count": hc.to_numpy()}))
        pred_by_lam[lam] = pd.concat(pred_rows, ignore_index=True) if pred_rows else pd.DataFrame()
        mae_m = float(np.concatenate(pool_m).mean())
        mae_b = float(np.concatenate(pool_b).mean())
        row = {"lambda": lam, "MAE_shrink": round(mae_m, 4),
               "MAE_baseline_BD": round(mae_b, 4),
               "Gain_pct_vs_BD": round(100 * (mae_b - mae_m) / mae_b, 3)}
        for g, v in sub_ae.items():
            sm = float(np.concatenate(v["s"]).mean()) if v["s"] else np.nan
            bm = float(np.concatenate(v["b"]).mean()) if v["b"] else np.nan
            row["MAE_shrink_" + g] = round(sm, 4) if np.isfinite(sm) else np.nan
            row["MAE_baseline_" + g] = round(bm, 4) if np.isfinite(bm) else np.nan
            row["Gain_subgroup_" + g] = round(100 * (bm - sm) / bm, 3) if bm else np.nan
        row_list.append(row)
        if verbose:
            print("lambda=%.0f MAE shrink %.2f vs BD %.2f (gain %.2f%%)"
                  % (lam, mae_m, mae_b, 100 * (mae_b - mae_m) / mae_b))
    return pd.DataFrame(row_list), pred_by_lam


# --------------------------------------------------------------------------
# T8 — régression quantile pondérée IPCW (optionnelle)
# --------------------------------------------------------------------------
def ipcw_weights(train, grid_sample=None):
    """Poids IPCW: w = 1 / G(T) sur le train, G = KM de la censure."""
    T = train.Duration.to_numpy(float)
    E = train.Event.to_numpy(int)
    km = KaplanMeierFitter().fit(T, event_observed=(1 - E).astype(int))
    g = np.clip(km.survival_function_at_times(T).to_numpy().squeeze(), 0.02, 1.0)
    return 1.0 / g


def run_ipcw_quantile(df, alpha=0.5, shrink_k=20, max_folds=None, verbose=True,
                      n_estimators=200):
    """GradientBoostingRegressor (quantile loss) sur Duration, pondéré IPCW,
    memes plis/features PIT que le reste du pipeline.

    Retourne (metrics_df, pred_df) : pred_df regroupe les lignes test payées
    (Fold, Duration, Event, BD, Q50_Quantile, End_Customer, Hist_Paid_Count).
    """
    from sklearn.ensemble import GradientBoostingRegressor
    folds, excluded, years = fp.temporal_folds(df)
    if max_folds is not None:
        folds = folds.head(max_folds)
    fold_rows = []
    pred_rows = []
    for fd in folds.itertuples():
        fy, tr_f, te_f, gmed, gmean, grid = prepare_fold(df, fd)
        if shrink_k is None:
            Xtr, Xte, cols, enc = base_design(tr_f, te_f)
        else:
            Xtr, Xte, cols, enc = shrink_design(tr_f, te_f, shrink_k)
        w = ipcw_weights(tr_f)
        model = GradientBoostingRegressor(loss="quantile", alpha=alpha,
                                          n_estimators=n_estimators,
                                          random_state=fp.SEED)
        model.fit(Xtr.to_numpy(float), tr_f.Duration.to_numpy(float), sample_weight=w)
        pred = model.predict(Xte.to_numpy(float))
        paid = te_f[te_f.Event.eq(1)]
        pos = np.flatnonzero(te_f.Event.to_numpy(int) == 1)
        if len(paid) == 0:
            continue
        q50_p = pred[pos]
        dur_p = paid.Duration.to_numpy(float)
        bd_p = paid.BD.to_numpy(float)
        mae_m, n_m = fp.pooled_mae(dur_p, q50_p)
        mae_b, n_b = fp.pooled_mae(dur_p, bd_p)
        fold_rows.append({"Fold": int(fy), "MAE_quantile": mae_m,
                          "MAE_baseline": mae_b, "N_paid": n_m})
        pred_rows.append(pd.DataFrame({
            "Fold": int(fy), "Duration": dur_p,
            "Event": np.ones(len(dur_p), dtype=int),
            "BD": bd_p, "Q50_Quantile": q50_p,
            "End_Customer": paid.End_Customer.astype("string").to_numpy(),
            "Hist_Paid_Count": paid.Hist_Paid_Count.fillna(0).astype(int).to_numpy()}))
        if verbose:
            print("fold %d (%d) MAE quantile %.2f vs BD %.2f"
                  % (fy, int(fd.Test_Year), mae_m, mae_b))
    pred_df = pd.concat(pred_rows, ignore_index=True) if pred_rows else pd.DataFrame()
    return pd.DataFrame(fold_rows), pred_df