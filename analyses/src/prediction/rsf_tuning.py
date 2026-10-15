"""Recherche temporelle compacte et rigoureuse des hyperparamètres du RSF maison.

Les plis, le prétraitement, la grille de survie et la baseline sont construits
SANS regarder le futur (recensoring du train à sa clôture, features point-in-time).
Le test de chaque pli est celui du pipeline de production (fp.run_walkforward) :
les lignes de l'année N ne sont PAS recensées à nouveau, pour une comparaison
pomme-à-pomme avec les métriques poolées du notebook 04.

TÂCHE 1 — suppression du biais de sélection par VALIDATION IMBRIQUÉE :
    - Recherche d'hyperparamètres : plis 2019-2024 uniquement (sélection de la
      configuration gagnante sur ces plis-là, critères a+b).
    - Confirmation finale : plis 2025-2026, JAMAIS vus pendant la recherche,
      avec la règle de décision COMPLÈTE (a : gain pooled >= 2% ; b : >= 60%
      des plis ; c : IC95 bootstrap par CLIENT de la différence excluant 0 ;
      d : Wilcoxon apparié par client, p<0.05).
    - Si la confirmation échoue, la configuration est rejetée quel que soit son
      score de recherche (le gain initial de 2-3,4 % est alors documenté comme
      artefact de sélection).

Règle de décision finale (A4 harmonisée) :
    gain MAE poolé >= 2% (pondéré par le nombre de paiements test) ET
    gain sur >= 60% des plis temporels ET IC95 bootstrap client excluant 0 ET
    Wilcoxon apparié par client p<0.05. Sinon, la prédiction ponctuelle reste
    la médiane client (baseline).
"""
from __future__ import annotations
import json, pickle, warnings
from pathlib import Path
import numpy as np
import pandas as pd
from lifelines import KaplanMeierFitter
from lifelines.utils import concordance_index
from . import final_pipeline as fp

# Grille de recherche couverte : n_estimators, max_depth, min_samples_split,
# min_samples_leaf, max_features, max_samples (le bootstrap partiel optionnel).
# Les configurations à max_features=None (sqrt) sont nettement moins coûteuses ;
# max_features=0.3 n'est sondé qu'à n_estimators faible pour borner le temps.
DEFAULT_CONFIGS = [
    {"n_estimators": 40, "max_depth": 14, "min_samples_split": 8, "min_samples_leaf": 10, "max_features": None},
    {"n_estimators": 80, "max_depth": 14, "min_samples_split": 8, "min_samples_leaf": 10, "max_features": None},
    {"n_estimators": 40, "max_depth": 10, "min_samples_split": 8, "min_samples_leaf": 10, "max_features": None},
    {"n_estimators": 60, "max_depth": 20, "min_samples_split": 8, "min_samples_leaf": 10, "max_features": None},
    {"n_estimators": 40, "max_depth": 14, "min_samples_split": 4, "min_samples_leaf": 5, "max_features": None},
    {"n_estimators": 40, "max_depth": 14, "min_samples_split": 8, "min_samples_leaf": 20, "max_features": None},
    {"n_estimators": 40, "max_depth": 14, "min_samples_split": 8, "min_samples_leaf": 10, "max_features": None, "max_samples": 0.63},
    {"n_estimators": 20, "max_depth": 14, "min_samples_split": 8, "min_samples_leaf": 10, "max_features": 0.3},
]


def _close(df, cutoff):
    x = fp.apply_closing(df, pd.Timestamp(cutoff)).copy()
    return x[x.Duration >= 0].copy()


def _grid(train):
    # Max exclusivement du train ; 30 jours de marge fixe.
    mx = max(120, int(np.nanmax(train.Duration.to_numpy(float))) + 30)
    return np.arange(0., mx + fp.GRID_STEP, fp.GRID_STEP, dtype=float)


def _baseline(train, test, gmed=None):
    """Médiane client (>=3 paiements) / moyenne client (>=1) / médiane globale.

    CORRECTION MÉTHODOLOGIQUE (TÂCHE 1) : la version historique tirait les
    statistiques client uniquement des paiements reçus à la clôture du train
    (tr ↦ apply_closing), ce qui sous-estimait l'historique réellement dispo-
    nible en point-in-time et rendait la baseline artificiellement faible.
    On utilise désormais les features PIT du pipeline (Hist_Delay_Median /
    Hist_Delay_Mean / Hist_Paid_Count), strictement identiques au BD de
    `fp.run_walkforward` — la comparaison est donc pomme-à-pomme avec la
    baseline de production (MAE poolée 22,00 j).
    """
    if gmed is None:
        gmed = float(train.loc[train.Event.eq(1), 'Duration'].median())
    n = pd.to_numeric(test.get('Hist_Paid_Count'), errors='coerce').fillna(0).to_numpy(float)
    med = pd.to_numeric(test.get('Hist_Delay_Median'), errors='coerce').to_numpy(float)
    mean = pd.to_numeric(test.get('Hist_Delay_Mean'), errors='coerce').to_numpy(float)
    out = np.where(n >= fp.MEDIAN_MIN_HISTORY, med,
                   np.where(n >= 1, mean, gmed))
    return np.asarray(out, float)


def _point(y, p):
    y = np.asarray(y, float); p = np.asarray(p, float); e = np.abs(p - y)
    if len(y) == 0:
        return {k: np.nan for k in ['N', 'MAE', 'MedAE', 'RMSE', 'Bias', 'Within7', 'Within15', 'Within30']}
    return {'N': int(len(y)), 'MAE': float(e.mean()), 'MedAE': float(np.median(e)),
            'RMSE': float(np.sqrt(np.mean((p - y) ** 2))), 'Bias': float(np.mean(p - y)),
            'Within7': float((e <= 7).mean()), 'Within15': float((e <= 15).mean()),
            'Within30': float((e <= 30).mean())}


def _ipcw_brier(T, E, p, h, trainT=None, trainE=None):
    T = np.asarray(T, float); E = np.asarray(E, int); p = np.asarray(p, float); n = len(T)
    km = KaplanMeierFitter().fit(np.asarray(trainT if trainT is not None else T, float),
                                 event_observed=1 - np.asarray(trainE if trainE is not None else E, int))
    def G(t):
        return max(float(km.predict(max(float(t) - 1e-8, 0))), 1e-3)
    y = ((E == 1) & (T <= h)).astype(float)
    w = np.where((E == 1) & (T <= h), 1 / np.array([G(t) for t in T]), np.where(T > h, 1 / G(h), 0.))
    return float(np.sum(w * (p - y) ** 2) / n)


def _importance(model, names):
    counts = np.zeros(len(names), float)
    for tr in model.trees:
        for node in getattr(tr, 'nodes', {}).values():
            if node and node[0] != 'leaf':
                counts[int(node[1])] += 1
    return {names[i]: float(v / counts.sum()) for i, v in enumerate(counts) if v > 0} if counts.sum() else {}


def _prepare_fold(df, fd):
    """Même découpage et features que fp.run_walkforward (test non recensé à nouveau).
    La baseline retournée est le BD de production (features PIT)."""
    y = int(fd.Test_Year)
    tr_end = pd.Timestamp(str(fd.Train_End))
    te_end = pd.Timestamp(str(fd.Test_End))
    tr = fp.apply_closing(df[df.Invoice_Date <= tr_end], tr_end)
    te = df[(df.Invoice_Date > tr_end) & (df.Invoice_Date <= te_end)].copy()
    comb = pd.concat([tr, te])
    feat = fp.add_customer_history_pit(comb)
    tr_f = tr.copy(); tr_f[feat.columns] = feat.loc[tr.index]
    te_f = te.copy(); te_f[feat.columns] = feat.loc[te.index]
    tr_f = fp.enrich_features(tr_f); te_f = fp.enrich_features(te_f)
    pre = fp.build_preprocessor(tr_f)
    Xtr = fp.apply_preprocessor(tr_f, pre)
    const = [c for c in Xtr if Xtr[c].nunique() <= 1]
    Xtr = Xtr.drop(columns=const)
    Xte = fp.apply_preprocessor(te_f, pre).reindex(columns=Xtr.columns, fill_value=0.)
    grid = _grid(tr)
    gmed = float(tr_f.loc[tr_f.Event.eq(1), 'Duration'].median())
    base = _baseline(tr_f, te_f, gmed)
    return y, tr_f, te_f, Xtr, Xte, grid, base, pre


def run_rsf_tuning(df, out_dir, configs=None, max_folds=None, holdout_years=(2025, 2026),
                   min_gain_pct=2.0, min_fold_win_rate=0.6, n_boot=500, verbose=True):
    """Validation imbriquée du RSF (TÂCHE 1).

    Paramètres
    ----------
    holdout_years : années de confirmation finale (jamais vues à la recherche),
        par défaut (2025, 2026). Tout pli dont l'année de test est <
        min(holdout_years) est un pli de RECHERCHE.
    min_gain_pct, min_fold_win_rate : seuils de la règle (critères a, b).
    n_boot : réplicats du bootstrap (par client) pour la confirmation.

    Retourne (metrics, agg, sub, im, report) où `report` contient la décision
    finale selon la règle complète A4.
    """
    out = Path(out_dir); out.mkdir(parents=True, exist_ok=True)
    configs = configs if configs is not None else DEFAULT_CONFIGS
    config_map = {f"cfg_{i:02d}": c for i, c in enumerate(configs)}
    holdout_years = set(int(y) for y in holdout_years)
    folds, excluded, years = fp.temporal_folds(df)
    if max_folds and len(folds) > max_folds:
        folds = folds.head(max_folds)
    rows, imp, subgroup = [], [], []
    fold_baselines = []
    fitted = {}

    # préparation unique de chaque pli (features PIT, baseline, grille)
    prepared = []
    for fd in folds.itertuples():
        try:
            y, tr_f, te_f, Xtr, Xte, grid, base, pre = _prepare_fold(df, fd)
        except Exception:
            continue
        if len(tr_f) < 100 or len(te_f) < 10 or int(tr_f.Event.sum()) < 30:
            continue
        prepared.append((int(fd.Fold), int(fd.Test_Year), y, tr_f, te_f, Xtr, Xte, grid, base, pre))

    if len(prepared) == 0:
        report = {"chosen": "Baseline_Mediane_Client", "baseline_mae": np.nan,
                  "reason": "aucun pli préparé", "configs": config_map,
                  "excluded_years": excluded, "nested": True,
                  "selection_rule": "validation imbriquée + règle complète (a-d)"}
        (out / "rsf_hyperparameters.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
        return pd.DataFrame(), pd.DataFrame(), pd.DataFrame(), pd.DataFrame(), report

    def is_holdout(y_test):
        return int(y_test) in holdout_years

    # --- passe 1 : évaluation de CHAQUE configuration sur les plis de recherche ---
    # stocke par configuration : pooled MAE modèle/baseline + prédictions de
    # confirmation (fold, durée, event, baseline, q50, client, historique).
    cfg_metrics = {k: [] for k in config_map}
    cfg_confirm = {k: [] for k in config_map}

    for fold_no, test_year, y, tr_f, te_f, Xtr, Xte, grid, base, pre in prepared:
        paid_mask = te_f.Event.to_numpy(int) == 1
        dur_paid = te_f.loc[paid_mask, "Duration"].to_numpy(float)
        base_paid = np.asarray(base[paid_mask], float)
        bm = _point(dur_paid, base_paid)
        fold_baselines.append({"Fold": fold_no, **bm})
        for ci, cfg in enumerate(configs):
            key = f"cfg_{ci:02d}"
            try:
                model = fp.RandomSurvivalForest(seed=fp.SEED + fold_no + ci, **cfg)
                model.fit(Xtr.to_numpy(float), tr_f.Duration.to_numpy(float),
                          tr_f.Event.to_numpy(int), grid)
                S = model.predict_survival(Xte.to_numpy(float), grid)
            except Exception:
                continue
            dout, probs = fp.dist_to_outputs(S, grid)
            q50 = dout["q50"]
            mae_m, n_m = fp.pooled_mae(dur_paid, np.asarray(q50)[paid_mask] if len(q50) == len(te_f) else q50[paid_mask])
            mae_b, n_b = fp.pooled_mae(dur_paid, base_paid)
            # stocker pour l'agrégation poolée par pli
            cfg_metrics[key].append({"Fold": fold_no, "Test_Year": test_year,
                                     "N_paid": int(n_m),
                                     "MAE_model": mae_m, "MAE_baseline": mae_b,
                                     "Better": bool(mae_m < mae_b)})
            if is_holdout(test_year):
                cfg_confirm[key].append(pd.DataFrame({
                    "Fold": fold_no, "Test_Year": test_year,
                    "Duration": te_f.loc[paid_mask, "Duration"].to_numpy(float),
                    "Event": np.ones(int(paid_mask.sum()), dtype=int),
                    "Q50_%s" % key: np.asarray(q50)[paid_mask],
                    "BD": base_paid,
                    "End_Customer": te_f.loc[paid_mask, "End_Customer"].astype("string").to_numpy(),
                    "Hist_Paid_Count": te_f.loc[paid_mask, "Hist_Paid_Count"].fillna(0).astype(int).to_numpy(),
                }))
            fitted[(fold_no, key)] = (model, pre, list(Xtr.columns), grid)
            if verbose:
                print("pli %d (test %d) cfg=%s MAE %.2f vs BD %.2f"
                      % (fold_no, test_year, key, mae_m, mae_b))

    # --- agrégat poolé par configuration sur les plis de RECHERCHE uniquement ---
    sel_rows = []
    for k in config_map:
        sub = cfg_metrics[k]
        if not sub:
            continue
        df_sub = pd.DataFrame(sub)
        search = df_sub[~df_sub["Test_Year"].isin(holdout_years)]
        if search.empty:
            continue
        wsum_m = float((search.MAE_model * search.N_paid).sum())
        wsum_b = float((search.MAE_baseline * search.N_paid).sum())
        ntot = float(search.N_paid.sum())
        pooled_m = float(wsum_m / ntot)
        pooled_b = float(wsum_b / ntot)
        gain = 100.0 * (pooled_b - pooled_m) / pooled_b if pooled_b > 0 else np.nan
        wins = int(search.Better.sum())
        n_folds = int(search.Fold.nunique())
        win_rate = wins / n_folds if n_folds else np.nan
        sel_rows.append({"Config": k, "N_paid_search": int(ntot),
                         "Pooled_MAE_search": pooled_m, "Pooled_MAE_baseline": pooled_b,
                         "Gain_vs_baseline_%": gain, "Folds_search": n_folds,
                         "Folds_better": wins, "Fold_win_rate": win_rate})
    sel = pd.DataFrame(sel_rows) if sel_rows else pd.DataFrame()
    bmae_search = float(sel["Pooled_MAE_baseline"].mean())
    chosen = "Baseline_Mediane_Client"
    if not sel.empty:
        elig = (sel["Gain_vs_baseline_%"] >= min_gain_pct) & (
            sel["Fold_win_rate"] >= min_fold_win_rate)
        eligible = sel[elig]
        if not eligible.empty:
            chosen = str(eligible.sort_values("Pooled_MAE_search").iloc[0]["Config"])

    # --- passe 2 : confirmation finale sur 2025-2026 (règle complète) ---
    hold_decision = None
    if chosen != "Baseline_Mediane_Client" and cfg_confirm[chosen]:
        conf_pool = pd.concat(cfg_confirm[chosen], ignore_index=True)
        hold_decision = fp.decision_rule(conf_pool, "Q50_%s" % chosen, "BD",
                                         min_gain_pct=min_gain_pct,
                                         min_fold_win_rate=min_fold_win_rate,
                                         n_boot=n_boot, cluster_col="End_Customer")
        final_chosen = "Baseline_Mediane_Client" if not hold_decision["decision"] else chosen
    else:
        hold_decision = {"decision": False,
                         "reason": "aucune configuration éligible en recherche "
                                   "(gain<%.0f%% ou plis<%.0f%%)" % (min_gain_pct, 100 * min_fold_win_rate),
                         "mae_model": np.nan, "mae_baseline": np.nan,
                         "gain_pct": np.nan, "fold_win_rate": np.nan}
        final_chosen = "Baseline_Mediane_Client"

    # --- sorties artefact ---
    metrics = pd.DataFrame([{**r, "Config": k} for k, v in cfg_metrics.items() for r in v]) \
        if any(cfg_metrics.values()) else pd.DataFrame()
    agg_out = pd.DataFrame()
    if not metrics.empty:
        port = metrics.groupby(["Config"]).agg(
            Folds=("Fold", "nunique"), N_paid=("N_paid", "sum"),
            Sum_AE_model=("MAE_model", lambda x: float((x * metrics.loc[x.index, "N_paid"]).sum())),
            Sum_AE_baseline=("MAE_baseline", lambda x: float((x * metrics.loc[x.index, "N_paid"]).sum())))
        port["Pooled_MAE_model"] = port["Sum_AE_model"] / port["N_paid"]
        port["Pooled_MAE_baseline"] = port["Sum_AE_baseline"] / port["N_paid"]
        port["Gain_vs_baseline_%"] = 100 * (port["Pooled_MAE_baseline"] - port["Pooled_MAE_model"]) / port["Pooled_MAE_baseline"]
        agg_out = port.reset_index()
    sub_df = pd.DataFrame(subgroup)
    im_df = pd.DataFrame(imp)

    report = {
        "chosen": chosen, "final_chosen": final_chosen,
        "baseline_mae": None, "selection_rule": "validation imbriquée + règle complète (a-d)",
        "nested": True,
        "search_years": sorted(sorted({int(t) for _, t, *_ in prepared if not is_holdout(t)})),
        "holdout_years": sorted(int(y) for y in holdout_years),
        "configs": config_map, "excluded_years": excluded,
        "search_selection": sel.to_dict("records") if not sel.empty else [],
        "holdout_decision": {k: (round(v, 4) if isinstance(v, float) else v)
                             for k, v in hold_decision.items()},
        "min_gain_pct": min_gain_pct, "min_fold_win_rate": min_fold_win_rate,
    }
    if metrics.empty:
        report["reason"] = "aucune métrique produite"
    if not metrics.empty:
        metrics.to_csv(out / "rsf_fold_metrics.csv", index=False)
    if not agg_out.empty:
        agg_out.to_csv(out / "rsf_pooled_search.csv", index=False)
    if not sel.empty:
        sel.to_csv(out / "rsf_selection_search.csv", index=False)
    if hold_decision is not None:
        with open(out / "rsf_holdout_decision.json", "w", encoding="utf8") as fh:
            json.dump(report["holdout_decision"], fh, ensure_ascii=False, indent=2, default=str)
    if not sub_df.empty:
        sub_df.to_csv(out / "rsf_subgroups.csv", index=False)
    if not im_df.empty:
        im_df.to_csv(out / "rsf_importance.csv", index=False)
    (out / "rsf_hyperparameters.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, default=str), encoding="utf8")
    if final_chosen != "Baseline_Mediane_Client" and fitted:
        last = max(fitted, key=lambda z: z[0])
        model, pre, cols, grid = fitted[(last[0], final_chosen)]
        with open(out / "rsf_best_model.pkl", "wb") as f:
            pickle.dump({"model": model, "preprocessor": pre, "columns": cols,
                         "grid": grid, "config": config_map[final_chosen]}, f)
    return metrics, agg_out, sub_df, im_df, report